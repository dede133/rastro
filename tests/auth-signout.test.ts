import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Pool } from 'pg';
import { makeSignature } from 'better-auth/crypto';
import { createAuth } from '../src/server/auth/auth.ts';
import { authHttp } from '../src/server/auth/http.ts';

// Better Auth real, con almacenamiento sintético e inyección de fallos; sin Google ni PostgreSQL.
async function fixture() {
  const pool = new Pool();
  const secret = 'synthetic-signout-secret-at-least-32-characters';
  const auth = createAuth(pool,{BETTER_AUTH_SECRET:secret});
  const context = await auth.$context;
  const now = new Date();
  const stored = {
    session:{id:'synthetic-session',token:'synthetic-token',userId:'synthetic-user',
      expiresAt:new Date(now.getTime()+604800000),createdAt:now,updatedAt:now,ipAddress:null,userAgent:null},
    user:{id:'synthetic-user',name:'Rastro-synthetic',email:'synthetic@example.test',emailVerified:true,
      image:null,createdAt:now,updatedAt:now},
  };
  let current: typeof stored | null = stored;
  let attempted = false;
  const fault = {mode:'none' as 'none'|'delete'|'noop'|'verify'};
  context.internalAdapter.findSession = async () => {
    if (fault.mode === 'verify' && attempted) throw new Error('synthetic-private-read-error');
    return current;
  };
  context.internalAdapter.findAccounts = async () => [];
  context.internalAdapter.deleteSession = async () => {
    attempted = true;
    if (fault.mode === 'delete') throw new Error('synthetic-private-delete-error');
    if (fault.mode !== 'noop') current = null;
  };
  const signature = await makeSignature(stored.session.token,secret);
  const headers = new Headers({origin:'http://localhost:3000','content-type':'application/json',
    cookie:`${context.authCookies.sessionToken.name}=${encodeURIComponent(stored.session.token+'.'+signature)}`});
  // Esta copia conserva la cookie anterior aunque la respuesta pida borrarla.
  const previousCookie = new Headers(headers);
  const http = authHttp(pool,auth,false);
  return {pool,auth,fault,previousCookie,
    close:() => http.auth(new Request('http://localhost:3000/api/auth/sign-out',{method:'POST',headers,body:'{}'})),
    replay:() => auth.api.getSession({headers:previousCookie,query:{disableRefresh:true}}),
  };
}

test('cierre normal e idempotente: la copia anterior de la cookie deja de autorizar',async()=>{
  const f = await fixture();
  try {
    assert(await f.replay());
    const response = await f.close();
    assert.equal(response.status,200);
    assert.equal((await response.json()).success,true);
    assert(response.headers.getSetCookie().some(value=>value.includes('Max-Age=0')));
    assert.equal(await f.replay(),null);
    assert.equal((await f.close()).status,200);
    assert.equal(await f.replay(),null);
  } finally { await f.pool.end(); }
});

for (const mode of ['delete','noop'] as const) {
  test(`cierre con fallo ${mode}: error controlado, cookie anterior válida y reintento`,async()=>{
    const f = await fixture();
    try {
      f.fault.mode = mode;
      const response = await f.close();
      assert.equal(response.status,503);
      assert.deepEqual(await response.json(),{error:'No se pudo completar la solicitud.'});
      assert.equal(response.headers.get('cache-control'),'no-store');
      assert.equal(response.headers.get('vary'),'Cookie');
      assert.equal(response.headers.getSetCookie().length,0);
      assert(await f.replay());
      f.fault.mode = 'none';
      assert.equal((await f.close()).status,200);
      assert.equal(await f.replay(),null);
    } finally { await f.pool.end(); }
  });
}

test('fallo al verificar la revocación: no confirma éxito ni borra la cookie',async()=>{
  const f = await fixture();
  try {
    f.fault.mode = 'verify';
    const response = await f.close();
    assert.equal(response.status,503);
    assert.deepEqual(await response.json(),{error:'No se pudo completar la solicitud.'});
    assert.equal(response.headers.getSetCookie().length,0);
    f.fault.mode = 'none';
    assert.equal(await f.replay(),null);
    assert.equal((await f.close()).status,200);
  } finally { await f.pool.end(); }
});
