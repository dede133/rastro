import { createTestAccount } from './helpers/accounts.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomBytes,randomUUID } from 'node:crypto';
import { mkdtemp,copyFile,unlink,rmdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { Pool } from 'pg';
import { makeSignature } from 'better-auth/crypto';
import { createAuth } from '../src/server/auth/auth.ts';
import { authAccess } from '../src/server/auth/access.ts';
import { authHttp } from '../src/server/auth/http.ts';
import { authEnvironment,SESSION_SECONDS,SESSION_UPDATE_SECONDS } from '../src/server/auth/config.ts';
import { migrate } from '../src/server/model/migrate.ts';
import { lossStore } from '../src/server/model/losses.ts';

if (!/^rastro-ras003-test-[a-f0-9]{12}$/.test(process.env.RAS002_TEST_PROJECT ?? '')
  || process.env.PGHOST !== '127.0.0.1' || process.env.PGDATABASE !== 'rastro_ras002_test') throw new Error('Base aislada obligatoria.');
const pool=new Pool({password:process.env.POSTGRES_PASSWORD,max:5});
const secret=process.env.RAS003_TEST_SECRET ?? randomBytes(32).toString('base64url');
const env={BETTER_AUTH_URL:'http://localhost:3000',BETTER_AUTH_SECRET:secret,GOOGLE_CLIENT_ID:'synthetic.apps.googleusercontent.com',GOOGLE_CLIENT_SECRET:'synthetic-secret-only'};
const auth=createAuth(pool,env),access=authAccess(pool,auth),http=authHttp(pool,auth,true);
const store=lossStore(pool);
async function activeAccount(headers: Headers) {
  const result=await access.resolve(headers);
  assert(result.state==='active','La fixture necesita una cuenta activa.');
  return result.account;
}

const draft={species:'dog',description:'Pérdida sintética preservada',position:{longitude:2.18,latitude:41.38},event:{kind:'unknown' as const}};
const request=(endpoint: string,body?:unknown,headers = new Headers({origin:env.BETTER_AUTH_URL})) => new Request(env.BETTER_AUTH_URL+endpoint,
  {method:body === undefined ? 'GET' : 'POST',headers:new Headers({...Object.fromEntries(headers),'content-type':'application/json'}),...(body === undefined ? {} : {body:JSON.stringify(body)})});

test('RAS-003: Better Auth y permisos con fixtures sintéticas; NO verifica Google real',async t=>{
  try {
    let synthetic='',loss='';
    await t.test('actualización desde RAS-002 preserva identidades, datos y restricciones',async()=>{
      const directory=await mkdtemp(path.join(tmpdir(),'rastro-auth-migration-'));
      const file=path.join(directory,'0001_ras002.sql');
      try {
        await copyFile('migrations/0001_ras002.sql',file);await migrate(pool,pathToFileURL(directory+path.sep));
        synthetic=await createTestAccount(pool,'Alias sintético previo');
        await pool.query('INSERT INTO google_identity(subject,account_id) VALUES($1,$2)',['synthetic-shared-subject',synthetic]);
        loss=await store.create(synthetic,draft);await store.create(synthetic,{...draft,description:'Segunda pérdida sintética'});
        const before=await store.readPublic(loss),position=await store.readOwnPosition(synthetic,loss);
        await migrate(pool);await migrate(pool);
        assert.deepEqual(await store.readPublic(loss),before);assert.deepEqual(await store.readOwnPosition(synthetic,loss),position);
        assert.equal((await pool.query('SELECT account_id FROM google_identity WHERE subject=$1',['synthetic-shared-subject'])).rows[0].account_id,synthetic);
        const counts=(await pool.query("SELECT count(*)::int n FROM pg_constraint WHERE conrelid IN ('notice'::regclass,'animal_case'::regclass,'private_location'::regclass) AND contype='f' AND convalidated")).rows[0];
        assert.equal(counts.n,5);
        assert.equal((await pool.query("SELECT indexdef FROM pg_indexes WHERE indexname='notice_public_center_gist'")).rowCount,1);
      } finally { await unlink(file);await rmdir(directory); }
    });
    const context=await auth.$context;
    const user=await context.internalAdapter.createUser({name:'Nombre privado de Google',email:'private.synthetic@example.test',emailVerified:true},{method:'oauth',oauth:{providerId:'google'}});
    await context.internalAdapter.createAccount({userId:user.id,providerId:'google',accountId:'synthetic-shared-subject',accessToken:'synthetic-oauth-token',idToken:'synthetic-id-token'});
    const createSession=async()=>{
      const session=await context.internalAdapter.createSession(user.id,false);
      assert(session);
      const signed=encodeURIComponent(`${session.token}.${await makeSignature(session.token,secret)}`);
      return {session,headers:new Headers({cookie:`${context.authCookies.sessionToken.name}=${signed}`,origin:env.BETTER_AUTH_URL})};
    };
    let localId='';
    await t.test('configuración, alias neutral, tokens no persistidos e identidad sintética separada',async()=>{
      assert.equal(auth.options.session?.expiresIn,SESSION_SECONDS);assert.equal(SESSION_SECONDS,604800);
      assert.equal(auth.options.session?.updateAge,SESSION_UPDATE_SECONDS);assert.equal(SESSION_UPDATE_SECONDS,86400);
      assert.equal(auth.options.account?.accountLinking?.enabled,false);
      assert.match(user.name,/^Rastro-[a-f0-9]{12}$/);assert.equal(user.image,null);
      const tokens=(await pool.query('SELECT access_token,id_token FROM auth_account WHERE user_id=$1',[user.id])).rows[0];
      assert.deepEqual(tokens,{access_token:null,id_token:null});
      const fixture=await createSession();
      const locals=await Promise.all(Array.from({length:3},()=>activeAccount(fixture.headers)));
      assert.equal(new Set(locals.map(x=>x.id)).size,1);localId=locals[0].id;assert.notEqual(localId,synthetic);
      assert.equal(locals[0].role,'member');assert.match(locals[0].alias,/^Rastro-[a-f0-9]{12}$/);
      const response=await http.sessionStatus(request('/api/session',undefined,fixture.headers));
      assert.equal(response.headers.get('cache-control'),'no-store');
      const payload=await response.json();assert.deepEqual(Object.keys(payload).sort(),['alias','googleConfigured','state']);
      assert.equal(payload.state,'active');assert(!JSON.stringify(payload).includes(user.email));assert(!JSON.stringify(payload).includes('Nombre privado'));
      assert.equal((await pool.query('SELECT account_id FROM google_identity WHERE subject=$1',['synthetic-shared-subject'])).rows[0].account_id,synthetic);
    });
    await t.test('sesión ausente, firma incorrecta, expiración, revocación y cierre real en Better Auth',async()=>{
      assert.equal((await access.resolve(new Headers())).state,'anonymous');
      assert.equal((await access.resolve(new Headers({cookie:`${context.authCookies.sessionToken.name}=forged.invalid`}))).state,'anonymous');
      const expired=await createSession();await pool.query("UPDATE auth_session SET expires_at=now()-interval '1 second' WHERE id=$1",[expired.session.id]);
      assert.equal((await access.resolve(expired.headers)).state,'anonymous');
      const revoked=await createSession();await pool.query('DELETE FROM auth_session WHERE id=$1',[revoked.session.id]);
      assert.equal((await access.resolve(revoked.headers)).state,'anonymous');
      const closing=await createSession();const response=await http.auth(request('/api/auth/sign-out',{},closing.headers));
      assert.equal(response.status,200);assert(response.headers.getSetCookie().some(x=>x.includes('Max-Age=0')));
      assert.equal((await access.resolve(closing.headers)).state,'anonymous');
      assert.equal((await pool.query('SELECT 1 FROM auth_session WHERE id=$1',[closing.session.id])).rowCount,0);
    });
    await t.test('fallo DELETE en PostgreSQL: no confirma cierre; cookie anterior y reintento HTTP',async()=>{
      const fixture=await createSession(),previousCookie=new Headers(fixture.headers);
      previousCookie.set('content-type','application/json');
      const base=process.env.RAS003_HTTP_URL!;
      await pool.query(`CREATE FUNCTION ras003_test_reject_delete() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN RAISE EXCEPTION 'synthetic-private-delete-failure'; END $$;
        CREATE TRIGGER ras003_test_reject_delete BEFORE DELETE ON auth_session
        FOR EACH ROW EXECUTE FUNCTION ras003_test_reject_delete()`);
      try {
        const responses=[await http.auth(request('/api/auth/sign-out',{},previousCookie)),
          await fetch(base+'/api/auth/sign-out',{method:'POST',headers:previousCookie,body:'{}'})];
        for (const response of responses) {
          assert.equal(response.status,503);
          assert.deepEqual(await response.json(),{error:'No se pudo completar la solicitud.'});
          assert.equal(response.headers.get('cache-control'),'no-store');
          assert.equal(response.headers.getSetCookie().length,0);
          assert.equal((await activeAccount(previousCookie)).id,localId);
          assert.equal((await (await fetch(base+'/api/session',{headers:previousCookie})).json()).state,'active');
        }
        assert.equal((await pool.query('SELECT 1 FROM auth_session WHERE id=$1',[fixture.session.id])).rowCount,1);
      } finally {
        await pool.query('DROP TRIGGER ras003_test_reject_delete ON auth_session; DROP FUNCTION ras003_test_reject_delete()');
      }
      const response=await fetch(base+'/api/auth/sign-out',{method:'POST',headers:previousCookie,body:'{}'});
      assert.equal(response.status,200);
      assert.equal((await response.json()).success,true);
      assert(response.headers.getSetCookie().some(value=>value.includes('Max-Age=0')));
      assert.equal((await access.resolve(previousCookie)).state,'anonymous');
      assert.equal((await (await fetch(base+'/api/session',{headers:previousCookie})).json()).state,'anonymous');
      assert.equal((await pool.query('SELECT 1 FROM auth_session WHERE id=$1',[fixture.session.id])).rowCount,0);
    });
    await t.test('rutas Next reales: estado mínimo, origen no autorizado, cierre y cookie revocada',async()=>{
      const base=process.env.RAS003_HTTP_URL;
      assert(base && /^http:\/\/127\.0\.0\.1:\d+$/.test(base));
      const fixture=await createSession();
      const status=await fetch(base+'/api/session',{headers:fixture.headers});assert.equal(status.status,200);
      const value=await status.json();assert.equal(value.state,'active');assert.match(value.alias,/^Rastro-/);
      assert.deepEqual(Object.keys(value).sort(),['alias','googleConfigured','state']);
      assert.equal(value.googleConfigured,false);assert.equal(status.headers.get('cache-control'),'no-store');
      const blocked=await fetch(base+'/api/auth/sign-out',{method:'POST',headers:{origin:'https://untrusted.example','content-type':'application/json'},body:'{}'});
      assert.equal(blocked.status,403);
      const closing=await fetch(base+'/api/auth/sign-out',{method:'POST',headers:fixture.headers});assert.equal(closing.status,200);
      assert.equal((await (await fetch(base+'/api/session',{headers:fixture.headers})).json()).state,'anonymous');
      const page=await fetch(base);assert.equal(page.status,200);const html=await page.text();
      assert(html.includes('Tu cuenta'));assert(html.includes('Comprobando sesión'));assert(!html.includes(user.email));assert(!html.includes(secret));
    });
    await t.test('renovación con umbral de un día y cookies HttpOnly/SameSite; 7 días',async()=>{
      const fixture=await createSession();
      const before=(await pool.query('SELECT expires_at FROM auth_session WHERE id=$1',[fixture.session.id])).rows[0].expires_at;
      assert(Math.abs(before.getTime()-Date.now()-SESSION_SECONDS*1000)<10000);
      await http.sessionStatus(request('/api/session',undefined,fixture.headers));
      assert.equal((await pool.query('SELECT expires_at FROM auth_session WHERE id=$1',[fixture.session.id])).rows[0].expires_at.getTime(),before.getTime());
      await pool.query("UPDATE auth_session SET expires_at=now()+interval '5 days',created_at=now()-interval '2 days',updated_at=now()-interval '2 days' WHERE id=$1",[fixture.session.id]);
      const response=await http.sessionStatus(request('/api/session',undefined,fixture.headers));
      assert.equal(response.status,200);const cookie=response.headers.getSetCookie().find(x=>x.includes(context.authCookies.sessionToken.name));
      assert(cookie);assert.match(cookie,/HttpOnly/i);assert.match(cookie,/SameSite=Lax/i);assert.match(cookie,/Max-Age=604800/i);
      const after=(await pool.query('SELECT expires_at FROM auth_session WHERE id=$1',[fixture.session.id])).rows[0].expires_at;
      assert(Math.abs(after.getTime()-Date.now()-SESSION_SECONDS*1000)<10000);
    });
    await t.test('autoría consultada en base y rol administrativo sin acceso a avisos ajenos',async()=>{
      const fixture=await createSession();await pool.query("UPDATE local_account SET role='admin' WHERE id=$1",[localId]);
      await assert.rejects(store.readOwnPosition((await activeAccount(fixture.headers)).id,loss),/no autorizado/);
      const own=await store.create(localId,draft);assert.equal((await store.readOwnPosition((await activeAccount(fixture.headers)).id,own)).privateRevision,1);
      await assert.rejects(store.readOwnPosition(localId,randomUUID()),/no autorizado/);
    });
    await t.test('suspensión con sesión abierta rechaza funciones privadas y revoca sesiones',async()=>{
      const fixture=await createSession();await pool.query("UPDATE local_account SET state='suspended' WHERE id=$1",[localId]);
      assert.equal((await access.resolve(fixture.headers)).state,'suspended');
      await assert.rejects(store.create(localId,draft),/no habilitada/);
      assert.equal((await pool.query('SELECT 1 FROM auth_session WHERE user_id=$1',[user.id])).rowCount,0);
      assert.equal((await access.resolve(fixture.headers)).state,'anonymous');
      assert.equal((await store.readPublic(loss))!.id,loss);
      await pool.query("UPDATE local_account SET state='active' WHERE id=$1",[localId]);
      assert.equal((await access.resolve(fixture.headers)).state,'anonymous');
    });
    await t.test('OAuth de inicio/CSRF; sin credenciales; rutas extra e ID tokens no expuestos',async()=>{
      const body={provider:'google',callbackURL:'/',errorCallbackURL:'/?auth=failed'};
      const noGoogle=authHttp(pool,createAuth(pool,{...env,GOOGLE_CLIENT_ID:'',GOOGLE_CLIENT_SECRET:''}),false);
      assert.equal((await noGoogle.auth(request('/api/auth/sign-in/social',body))).status,503);
      assert.equal((await http.auth(request('/api/auth/sign-in/social',body,new Headers({origin:'https://untrusted.example'})))).status,403);
      assert.equal((await http.auth(request('/api/auth/sign-out',{},new Headers({origin:'https://untrusted.example'})))).status,403);
      assert.equal((await http.auth(request('/api/auth/sign-up/email',{email:'attacker@example.test',password:'not-enabled'}))).status,404);
      assert.equal((await http.auth(request('/api/auth/update-user',{role:'admin',name:'unsafe'}))).status,404);
      assert.equal((await http.auth(request('/api/auth/sign-in/social',{...body,idToken:{token:'fake'}}))).status,400);
      const start=await http.auth(request('/api/auth/sign-in/social',body));assert.equal(start.status,200);
      const url=new URL((await start.json()).url);assert.equal(url.origin,'https://accounts.google.com');assert(url.searchParams.get('state'));
      assert.equal(url.searchParams.get('redirect_uri'),'http://localhost:3000/api/auth/callback/google');
      const before=(await pool.query('SELECT count(*)::int n FROM auth_session')).rows[0].n;
      await http.auth(request('/api/auth/callback/google?code=fake&state=invalid'));
      assert.equal((await pool.query('SELECT count(*)::int n FROM auth_session')).rows[0].n,before);
      assert.throws(()=>authEnvironment({...env,BETTER_AUTH_SECRET:''}));
      assert.throws(()=>authEnvironment({...env,BETTER_AUTH_URL:'http://untrusted.example'}));
    });
  } finally { await pool.end(); }
});
