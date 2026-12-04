import assert from 'node:assert/strict';
import { test } from 'node:test';
import { getEventListeners } from 'node:events';
import fs from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { readFile,readdir,utimes } from 'node:fs/promises';
import path from 'node:path';
import { Pool,type PoolClient } from 'pg';
import sharp from 'sharp';
import { makeSignature } from 'better-auth/crypto';
import { createAuth } from '../src/server/auth/auth.ts';
import { authAccess } from '../src/server/auth/access.ts';
import { caseStore } from '../src/server/model/cases.ts';
import { migrate } from '../src/server/model/migrate.ts';
import { noticeHttp } from '../src/server/notices/http.ts';
import { createNoticeLimits } from '../src/server/notices/limits.ts';
import { cleanPhotos,replacePhoto,publishPhoto,photoResponse } from '../src/server/photos/files.ts';
import { withPhotoProcessing,PhotoError } from '../src/server/photos/processor.ts';

if(!/^rastro-ras004-test-[a-f0-9]{12}$/.test(process.env.RAS002_TEST_PROJECT??'')||process.env.PGHOST!=='db'||process.env.PGDATABASE!=='rastro_ras002_test')throw new Error('Contenedor/base aislados obligatorios.');
const pool=new Pool({password:process.env.POSTGRES_PASSWORD,max:6}),folder=path.join(process.env.PRIVATE_IMAGES_DIR!,'photos');
const auth=createAuth(pool,{BETTER_AUTH_SECRET:process.env.BETTER_AUTH_SECRET});
const draft={species:'Perro',description:'CU04 sintético',position:{longitude:2.180012345,latitude:41.380012345},event:{kind:'unknown' as const}};
const files=async()=>(await readdir(folder).catch(()=>[] as string[])).sort();
const snapshot=async(id:string)=>(await pool.query('SELECT to_jsonb(n) n,to_jsonb(l) l,to_jsonb(c) c,to_jsonb(s) s,to_jsonb(p) p FROM notice n JOIN private_location l ON l.notice_id=n.id LEFT JOIN animal_case c ON c.notice_id=n.id LEFT JOIN sighting s ON s.notice_id=n.id LEFT JOIN notice_photo p ON p.notice_id=n.id WHERE n.id=$1',[id])).rows[0];

function barrier(){
  const entered=Promise.withResolvers<void>(),released=Promise.withResolvers<void>();
  return {ready:entered.promise,release:()=>released.resolve(),wait:async()=>{entered.resolve();await released.promise;}};
}
// Barreras sobre conexiones/consultas reales, sin carreras contra temporizadores.
function waitingPool(point:'connection'|'advisory'|'suggestions'|'row',gate:ReturnType<typeof barrier>){
  const observed={pid:0,writes:0};let paused=false;
  const wrapped=new Proxy(pool,{get(target,key){
    if(key==='connect')return async()=>{
      const client=await target.connect();observed.pid=(await client.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
      if(point==='connection'&&!paused){paused=true;await gate.wait();}
      return new Proxy(client,{get(c,prop){
        if(prop==='query')return async(query:unknown,...args:unknown[])=>{
          const text=typeof query==='string'?query:(query as {text?:string}).text??'';
          if(/^\s*(insert|update|delete)\b/i.test(text))observed.writes++;
          const result=await Reflect.apply(c.query,c,[query,...args]);
          if(!paused&&((point==='advisory'&&text.includes('pg_try_advisory_lock_shared'))||(point==='suggestions'&&text.includes('pg_advisory_xact_lock'))||(point==='row'&&/for update/i.test(text)))){paused=true;await gate.wait();}
          return result;
        };
        const value=Reflect.get(c,prop);return typeof value==='function'?value.bind(c):value;
      }});
    };
    const value=Reflect.get(target,key);return typeof value==='function'?value.bind(target):value;
  }}) as Pool;
  return {pool:wrapped,observed};
}

// Fallos en la frontera real de transacción, conservando el cliente de pg.
function faultPool(mode:'before'|'after'|'unavailable'|'pause',wait?:()=>Promise<void>):Pool {
  let fault=false;
  return new Proxy(pool,{get(target,prop){
    if(prop==='connect')return async()=>{
      const client=await target.connect();
      return new Proxy(client,{get(c,key){
        // Una conexión perdida no vuelve al pool con una transacción abierta.
        if(key==='release'&&mode==='unavailable')return ()=>c.release(true);
        if(key==='query')return async(query:unknown,...args:unknown[])=>{
          const text=typeof query==='string'?query:(query as {text?:string}).text??'';
          if(!fault&&/^commit$/i.test(text)){
            if(mode==='pause'){await wait!();return Reflect.apply(c.query,c,[query,...args]);}
            fault=true;if(mode==='after'){await Reflect.apply(c.query,c,[query,...args]);await wait?.();}throw new Error('Synthetic COMMIT fault');
          }
          if(fault&&mode==='unavailable')throw new Error('Synthetic connection unavailable');
          return Reflect.apply(c.query,c,[query,...args]);
        };const value=Reflect.get(c,key);return typeof value==='function'?value.bind(c):value;
      }}) as PoolClient;
    };const value=Reflect.get(target,prop);return typeof value==='function'?value.bind(target):value;
  }});
}

test('CU04: edición de fotografía, integridad SQL/archivos y permisos',async t=>{
  try{
    await migrate(pool);const ctx=await auth.$context;
    async function fixture(label:string){
      const user=await ctx.internalAdapter.createUser({name:label,email:label+'@example.test',emailVerified:true},{method:'oauth',oauth:{providerId:'google'}});
      await ctx.internalAdapter.createAccount({userId:user.id,providerId:'google',accountId:label});
      const session=await ctx.internalAdapter.createSession(user.id,false);assert(session);
      const cookie=ctx.authCookies.sessionToken.name+'='+encodeURIComponent(session.token+'.'+await makeSignature(session.token,process.env.BETTER_AUTH_SECRET!));
      const resolved=await authAccess(pool,auth).resolve(new Headers({cookie}));assert(resolved.state==='active');return {cookie,id:resolved.account.id};
    }
    const owner=await fixture('cu04-owner'),other=await fixture('cu04-admin');
    await pool.query("UPDATE local_account SET role='admin' WHERE id=$1",[other.id]);
    const input=await sharp({create:{width:80,height:40,channels:3,background:'#315d47'}}).png().toBuffer();
    const treated=await withPhotoProcessing(process=>process(input));
    const cases=caseStore(pool),sightings=caseStore(pool,undefined,'sighting');
    const request=(url:string,method='GET',body?:unknown,cookie=owner.cookie)=>fetch('http://127.0.0.1:3000'+url,{method,headers:{cookie,origin:'http://localhost:3000',...(body instanceof FormData?{}:{'content-type':'application/json'})},...(body===undefined?{}:{body:body instanceof FormData?body:JSON.stringify(body)})});
    function form(payload:unknown,photo:Buffer|null=input){const f=new FormData();f.set('payload',JSON.stringify(payload));if(photo)f.set('photo',new Blob([new Uint8Array(photo)]),'untrusted.png');return f;}
    for(const kind of ['loss','finding','sighting'] as const){
      const store=kind==='sighting'?sightings:cases;
      const parent=kind==='sighting'?await cases.create(other.id,{...draft,kind:'loss'}):undefined;
      const id=kind==='sighting'?await sightings.createSighting(owner.id,{...draft,kind,caseId:parent}):await cases.create(owner.id,{...draft,kind});
      const url=(kind==='sighting'?'/api/sightings/':'/api/cases/')+id;
      const own=()=>store.readOwn(owner.id,id);
      const edit=async(action='keep',data=draft,photo:Buffer|null=null)=>request(url,'PATCH',photo?form({input:data,revisions:(await own()).revisions,photoAction:action},photo):{input:data,revisions:(await own()).revisions,photoAction:action});
      await t.test(kind+': añadir/conservar/sustituir/retirar; revisiones y estado',async()=>{
        // Caso propio cerrado y avistamiento vinculado a cerrado se corrigen igual.
        if(parent){const p=await cases.readOwn(other.id,parent);await cases.close(other.id,parent,p.revisions);}
        else await cases.close(owner.id,id,(await own()).revisions);
        const before=await snapshot(id),parentBefore=parent?await snapshot(parent):null;
        assert.equal((await edit('replace',draft,input)).status,200);
        const added=await snapshot(id);assert(added.p);assert.equal(added.n.public_revision,before.n.public_revision+1);assert.notEqual(added.n.public_updated_at,before.n.public_updated_at);assert.deepEqual(added.l,before.l);
        assert.equal((await own()).photo?.width,80);
        const oldFile=path.join(folder,added.p.storage_key+'.webp'),bytes=await readFile(oldFile);
        assert.equal((await edit()).status,200);assert.deepEqual(await snapshot(id),added);
        assert.equal((await edit('keep',{...draft,description:'Texto corregido'})).status,200);const text=await snapshot(id);assert.deepEqual(text.p,added.p);assert.deepEqual(await readFile(oldFile),bytes);
        assert.equal((await edit('replace',{...draft,description:'Foto y texto juntos'},input)).status,200);
        const replaced=await snapshot(id);assert.notEqual(replaced.p.storage_key,added.p.storage_key);assert.equal(replaced.n.public_revision,text.n.public_revision+1);assert.deepEqual(replaced.l,before.l);assert.deepEqual(await readFile(oldFile),bytes);
        for(const field of ['author_id','published_at','visibility'])assert.equal(replaced.n[field],before.n[field]);assert.deepEqual(replaced.c,before.c);assert.deepEqual(replaced.s,before.s);
        assert.equal((await edit('remove')).status,200);const removed=await snapshot(id);assert.equal(removed.p,null);assert.equal(removed.n.public_revision,replaced.n.public_revision+1);assert.deepEqual(removed.l,before.l);
        for(const method of ['GET','HEAD'])assert.equal((await request('/api/cases/'+id+'/image',method)).status,404);
        assert.equal((await edit('remove')).status,200);assert.deepEqual(await snapshot(id),removed);
        assert.equal((await edit('replace',draft,input)).status,200);
        // Un movimiento exclusivamente privado no regenera ni cambia la foto.
        const fresh=await snapshot(id),publicBefore=await (await request('/api/cases/'+id)).json();
        assert.equal((await edit('keep',{...draft,position:{...draft.position,latitude:41.380022345}})).status,200);
        const moved=await snapshot(id);assert.equal(moved.l.private_revision,fresh.l.private_revision+1);assert.deepEqual(moved.p,fresh.p);assert.deepEqual(await (await request('/api/cases/'+id)).json(),publicBefore);
        if(parent)assert.deepEqual(await snapshot(parent),parentBefore);
      });
      await t.test(kind+': imagen inválida, multipart ambiguo, autoría, ocultación y HEAD',async()=>{
        const before=await snapshot(id),original=await files(),payload={input:draft,revisions:(await own()).revisions,photoAction:'replace'};
        assert.equal((await request(url,'PATCH',form(payload,Buffer.from('invalid')))).status,400);
        assert.equal((await request(url,'PATCH',form(payload,Buffer.alloc(10_000_001)))).status,413);
        for(const photoAction of ['keep','remove'])assert.equal((await request(url,'PATCH',form({...payload,photoAction}))).status,400);
        for(const photoAction of ['replace','unknown',null])assert.equal((await request(url,'PATCH',{...payload,photoAction})).status,400);
        const duplicate=form(payload);duplicate.append('photo',new Blob([new Uint8Array(input)]),'extra.png');assert.equal((await request(url,'PATCH',duplicate)).status,400);
        const extra=form(payload);extra.append('forged','x');assert.equal((await request(url,'PATCH',extra)).status,400);
        assert.equal((await request(url,'PATCH',form(payload),'')).status,401);assert.equal((await request(url,'PATCH',form(payload),other.cookie)).status,404);
        assert.deepEqual(await snapshot(id),before);assert.deepEqual(await files(),original);
        if(parent)await pool.query("UPDATE notice SET visibility='hidden' WHERE id=$1",[parent]);
        await pool.query("UPDATE notice SET visibility='hidden' WHERE id=$1",[id]);
        for(const method of ['GET','HEAD']){
          assert.equal((await request('/api/cases/'+id+'/image',method)).status,404);
          const photo=await request(url+'/own?view=photo',method);assert.equal(photo.status,200);assert(photo.headers.get('vary')?.split(',').some(value=>value.trim()==='Cookie'));assert.equal(photo.headers.get('cache-control'),'no-store');if(method==='HEAD')assert.equal((await photo.arrayBuffer()).byteLength,0);
          assert.equal((await request(url+'/own?view=photo',method,undefined,other.cookie)).status,404);
          assert.equal((await request(url+'/own?view=photo',method,undefined,'')).status,401);
        }
        const linked=parent?await snapshot(parent):null;
        assert.equal((await edit('replace',draft,input)).status,200);assert.equal((await snapshot(id)).n.visibility,'hidden');
        if(parent)assert.deepEqual(await snapshot(parent),linked);
      });
      await t.test(kind+': conflictos públicos/privados, dos escritores y rollback',async()=>{
        const stale=(await own()).revisions,original=await files();
        const responses=await Promise.all(['replace','remove'].map(photoAction=>request(url,'PATCH',photoAction==='replace'?form({input:draft,revisions:stale,photoAction}):{input:draft,revisions:stale,photoAction})));
        assert.deepEqual(responses.map(r=>r.status).sort(),[200,409]);
        const before=await snapshot(id),current=(await own()).revisions;
        for(const revisions of [{...current,publicRevision:current.publicRevision+1},{...current,privateRevision:current.privateRevision+1}])for(const photoAction of ['replace','remove'])assert.equal((await request(url,'PATCH',photoAction==='replace'?form({input:draft,revisions,photoAction}):{input:draft,revisions,photoAction})).status,409);
        assert.deepEqual(await snapshot(id),before);
        const afterConflict=await files();assert(afterConflict.length<=original.length+1);for(const file of original)assert(afterConflict.includes(file));
        await pool.query("CREATE FUNCTION cu04_fail() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'synthetic'; END $$; CREATE TRIGGER cu04_fail BEFORE UPDATE ON notice FOR EACH ROW EXECUTE FUNCTION cu04_fail()");
        try{for(const photoAction of ['replace','remove']){
          const result=await edit(photoAction,{...draft,description:'Rollback',position:{longitude:2.4,latitude:41.5}},photoAction==='replace'?input:null);assert.equal(result.status,503);assert.deepEqual(await snapshot(id),before);assert.deepEqual(await files(),afterConflict);
        }}finally{await pool.query('DROP TRIGGER cu04_fail ON notice; DROP FUNCTION cu04_fail()');}
        // Asegurar una foto anterior para los escenarios de frontera SQL.
        assert.equal((await edit('replace',draft,input)).status,200);
      });
      await t.test(kind+': COMMIT incierto y limpieza concurrente conservan referencias',async()=>{
        for(const mode of ['before','after','unavailable'] as const){
          const before=await snapshot(id),original=await files();
          await assert.rejects(replacePhoto(faultPool(mode),owner.id,id,(await own()).revisions,draft,treated,undefined,kind==='sighting'?'sighting':'case'));
          const after=await snapshot(id);assert(await readFile(path.join(folder,before.p.storage_key+'.webp')));
          if(mode==='after'){assert.notEqual(after.p.storage_key,before.p.storage_key);assert.equal(after.n.public_revision,before.n.public_revision+1);assert(await readFile(path.join(folder,after.p.storage_key+'.webp')));}
          else{assert.deepEqual(after,before);assert.equal((await files()).length,original.length+Number(mode==='unavailable'));}
        }
        // Retirar no escribe archivos ni borra la copia previa, incluso si se
        // pierde el resultado SQL. El error nunca se transforma en éxito.
        for(const mode of ['before','after','unavailable'] as const){
          const before=await snapshot(id),original=await files();
          await assert.rejects(caseStore(faultPool(mode),undefined,kind==='sighting'?'sighting':'case').replace(owner.id,id,(await own()).revisions,draft,null));
          const after=await snapshot(id);assert.deepEqual(await files(),original);
          if(mode==='after'){assert.equal(after.p,null);assert.equal(after.n.public_revision,before.n.public_revision+1);}
          else assert.deepEqual(after,before);
          await replacePhoto(pool,owner.id,id,(await own()).revisions,draft,treated,undefined,kind==='sighting'?'sighting':'case');
        }
        const controller=new AbortController(),expected=(await own()).revisions;
        await assert.rejects(withPhotoProcessing(()=>replacePhoto(faultPool('after',async()=>{controller.abort();}),owner.id,id,expected,draft,treated,undefined,kind==='sighting'?'sighting':'case',controller.signal),controller.signal),(e:unknown)=>e instanceof Error&&!(e instanceof DOMException&&e.name==='AbortError'));
        const committed=await snapshot(id);assert.equal(committed.n.public_revision,expected.publicRevision+1);assert(await readFile(path.join(folder,committed.p.storage_key+'.webp')));
        let release!:()=>void,entered!:()=>void;const barrier=new Promise<void>(r=>{release=r;}),ready=new Promise<void>(r=>{entered=r;});
        const running=replacePhoto(faultPool('pause',async()=>{entered();await barrier;}),owner.id,id,(await own()).revisions,draft,treated,undefined,kind==='sighting'?'sighting':'case');
        await ready;try{await assert.rejects(cleanPhotos(pool,true),PhotoError);}finally{release();}await running;
        const before=await snapshot(id),old=new Date(Date.now()-25*3600_000);await utimes(path.join(folder,before.p.storage_key+'.webp'),old,old);
        const cleaned=await cleanPhotos(pool);assert(!cleaned.candidates.some(f=>f.file===before.p.storage_key+'.webp'));assert(await readFile(path.join(folder,before.p.storage_key+'.webp')));
      });
    }
    await t.test('cancelación determinista en conexión, bloqueo, sync y lectura previa a escribir',{timeout:30_000},async t=>{
      const id=await cases.create(owner.id,{...draft,kind:'loss'});
      await replacePhoto(pool,owner.id,id,(await cases.readOwn(owner.id,id)).revisions,draft,treated);
      const changed={...draft,description:'No debe guardarse',position:{longitude:2.4,latitude:41.5}};
      const before=await snapshot(id),original=await files(),previous=await readFile(path.join(folder,before.p.storage_key+'.webp'));
      const intact=async()=>{assert.deepEqual(await snapshot(id),before);assert.deepEqual(await files(),original);assert.deepEqual(await readFile(path.join(folder,before.p.storage_key+'.webp')),previous);};
      const available=async(pid?:number)=>{
        assert.equal(await withPhotoProcessing(async()=>true),true);
        // Estas consultas solo pueden tener éxito si la conexión/bloqueo se liberó.
        const exclusive=await pool.connect();
        try{assert.equal((await exclusive.query('SELECT pg_try_advisory_lock(25831,4) ok')).rows[0].ok,true);await exclusive.query('SELECT pg_advisory_unlock(25831,4)');}finally{exclusive.release();}
        if(pid)assert.equal((await pool.query("SELECT count(*)::int n FROM pg_stat_activity WHERE pid=$1 AND state='idle in transaction'",[pid])).rows[0].n,0);
        assert.equal(pool.waitingCount,0);assert.equal(pool.idleCount,pool.totalCount);
      };
      for(const point of ['connection','advisory','suggestions'] as const){
        const gate=barrier(),controller=new AbortController(),waiting=waitingPool(point,gate);
        const running=withPhotoProcessing(async process=>replacePhoto(waiting.pool,owner.id,id,(await cases.readOwn(owner.id,id)).revisions,changed,await process(input),undefined,'case',controller.signal),controller.signal);
        try{
          await gate.ready;
          if(point==='suggestions'){
            // El archivo propio ya está sincronizado antes de abrir la
            // transacción. Aún no tiene referencia SQL y se retirará al cancelar.
            assert.deepEqual(await snapshot(id),before);
            assert.deepEqual(await readFile(path.join(folder,before.p.storage_key+'.webp')),previous);
            const added=(await files()).filter(file=>!original.includes(file));assert.equal(added.length,1);
            assert.deepEqual(await readFile(path.join(folder,added[0])),treated.data);
            assert.equal((await pool.query('SELECT 1 FROM notice_photo WHERE storage_key=$1',[added[0].replace(/\.webp$/,'')])).rowCount,0);
          }else await intact();
          controller.abort();
          await assert.rejects(withPhotoProcessing(async()=>true),PhotoError);
        }finally{controller.abort();gate.release();await assert.rejects(running,(e:unknown)=>e instanceof DOMException&&e.name==='AbortError');}
        assert.equal(waiting.observed.writes,0);await intact();await available(waiting.observed.pid);
      }
      // Interceptar sync real y propagar los exports nativos usados por files.ts.
      // No se añade ningún hook de pruebas al código de producción.
      const gate=barrier(),controller=new AbortController(),open=fs.open;
      const mock=t.mock.method(fs,'open',async(...args:Parameters<typeof fs.open>)=>{
        const handle=await open(...args);
        if(args[1]==='wx'){
          const sync=handle.sync.bind(handle);
          t.mock.method(handle,'sync',async()=>{await sync();await gate.wait();});
        }
        return handle;
      });syncBuiltinESMExports();
      const req=new Request('http://localhost:3000/api/cases/'+id,{method:'PATCH',headers:{cookie:owner.cookie,origin:'http://localhost:3000'},body:form({input:changed,revisions:(await cases.readOwn(owner.id,id)).revisions,photoAction:'replace'}),signal:controller.signal});
      const running=noticeHttp(pool,auth).update(req,id);
      try{
        await gate.ready;const added=(await files()).filter(file=>!original.includes(file));assert.equal(added.length,1);assert.deepEqual(await readFile(path.join(folder,added[0])),treated.data);assert.deepEqual(await snapshot(id),before);
        controller.abort();await assert.rejects(withPhotoProcessing(async()=>true),PhotoError);
      }finally{gate.release();}
      try{const response=await running;assert.equal(response.status,400);assert.match((await response.json()).error,/cancelado/);}finally{mock.mock.restore();syncBuiltinESMExports();}
      await intact();await available();
      for(const photoAction of ['keep','remove'] as const){
        const gate=barrier(),controller=new AbortController(),waiting=waitingPool('row',gate);
        const request=new Request('http://localhost:3000/api/cases/'+id,{method:'PATCH',headers:{cookie:owner.cookie,origin:'http://localhost:3000','content-type':'application/json'},body:JSON.stringify({input:changed,revisions:{publicRevision:before.n.public_revision,privateRevision:before.l.private_revision},photoAction}),signal:controller.signal});
        const running=noticeHttp(waiting.pool,auth).update(request,id);
        try{await gate.ready;controller.abort();}finally{gate.release();}
        const response=await running;assert.equal(response.status,400);assert.match((await response.json()).error,/cancelado/);assert.equal(waiting.observed.writes,0);await intact();await available(waiting.observed.pid);
      }
    });
    await t.test('publicación compartida: cancelar tras sync no crea aviso ni deja copia; COMMIT iniciado se conserva',{timeout:30_000},async t=>{
      const original=await files(),count=async()=>(await pool.query('SELECT count(*)::int n FROM notice')).rows[0].n,before=await count();
      const gate=barrier(),controller=new AbortController(),open=fs.open;
      const mock=t.mock.method(fs,'open',async(...args:Parameters<typeof fs.open>)=>{
        const handle=await open(...args);if(args[1]==='wx'){const sync=handle.sync.bind(handle);t.mock.method(handle,'sync',async()=>{await sync();await gate.wait();});}return handle;
      });syncBuiltinESMExports();
      const request=new Request('http://localhost:3000/api/cases',{method:'POST',headers:{cookie:owner.cookie,origin:'http://localhost:3000'},body:form({...draft,kind:'loss'}),signal:controller.signal});
      const running=noticeHttp(pool,auth,undefined,'cases').publish(request);
      try{await gate.ready;assert.equal((await files()).length,original.length+1);controller.abort();}finally{gate.release();}
      try{assert.equal((await running).status,400);}finally{mock.mock.restore();syncBuiltinESMExports();}
      assert.equal(await count(),before);assert.deepEqual(await files(),original);assert.equal(await withPhotoProcessing(async()=>true),true);
      const duringCommit=new AbortController();
      await assert.rejects(withPhotoProcessing(()=>publishPhoto(faultPool('after',async()=>{duringCommit.abort();}),owner.id,{...draft,kind:'loss'},treated,duringCommit.signal),duringCommit.signal),(e:unknown)=>e instanceof Error&&!(e instanceof DOMException&&e.name==='AbortError'));
      assert.equal(await count(),before+1);const added=(await files()).filter(file=>!original.includes(file));assert.equal(added.length,1);assert.equal((await pool.query('SELECT count(*)::int n FROM notice_photo WHERE storage_key=$1',[added[0].replace(/\.webp$/,'')])).rows[0].n,1);assert.deepEqual(await readFile(path.join(folder,added[0])),treated.data);
      assert.equal(await withPhotoProcessing(async()=>true),true);
    });
    await t.test('suspensión transaccional, cuota compartida y cancelación del hijo en edición',async()=>{
      const id=await cases.create(owner.id,{...draft,kind:'loss'}),own=await cases.readOwn(owner.id,id),url='/api/cases/'+id;
      const controller=new AbortController(),payload={input:draft,revisions:own.revisions,photoAction:'replace'};
      const req=new Request('http://localhost:3000'+url,{method:'PATCH',headers:{cookie:owner.cookie,origin:'http://localhost:3000'},body:form(payload),signal:controller.signal});
      const before=await snapshot(id),original=await files(),running=noticeHttp(pool,auth).update(req,id);let child=0;
      for(let i=0;i<200&&!child;i++){const children=(await readFile('/proc/'+process.pid+'/task/'+process.pid+'/children','utf8')).trim().split(/\s+/).filter(Boolean);if(children.length)child=Number(children[0]);else await new Promise(r=>setTimeout(r,10));}
      assert(child);process.kill(child,'SIGSTOP');controller.abort();
      await assert.rejects(withPhotoProcessing(async()=>true),PhotoError);assert.equal((await running).status,400);assert.throws(()=>process.kill(child,0));assert.equal(getEventListeners(req.signal,'abort').length,0);assert.deepEqual(await snapshot(id),before);assert.deepEqual(await files(),original);
      assert.equal(await withPhotoProcessing(async()=>true),true);
      const limit=createNoticeLimits({RASTRO_PUBLISH_LIMIT:'1'}),mutation=()=>new Request('http://localhost:3000'+url,{method:'PATCH',headers:{cookie:owner.cookie,origin:'http://localhost:3000'},body:form(payload)});
      assert.equal((await noticeHttp(pool,auth,limit,'cases').update(mutation(),id)).status,200);
      assert.equal((await noticeHttp(pool,auth,limit,'sightings').update(mutation(),id)).status,429);
      const current=await cases.readOwn(owner.id,id);await pool.query("UPDATE local_account SET state='suspended' WHERE id=$1",[owner.id]);
      const suspended=await snapshot(id),suspendedFiles=await files();
      assert.equal((await request(url,'PATCH',form({...payload,revisions:current.revisions}))).status,403);
      await assert.rejects(replacePhoto(pool,owner.id,id,current.revisions,draft,treated));assert.deepEqual(await snapshot(id),suspended);assert.deepEqual(await files(),suspendedFiles);
      assert.equal((await photoResponse(pool,id)).status,200);
    });
  }finally{await pool.end();}
});
