import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fork,execFileSync,type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { request as httpRequest } from 'node:http';
import { readFile,readdir } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { Pool } from 'pg';
import sharp from 'sharp';
import { makeSignature } from 'better-auth/crypto';
import { createAuth } from '../src/server/auth/auth.ts';
import { authAccess } from '../src/server/auth/access.ts';
import { migrate } from '../src/server/model/migrate.ts';

if(!/^rastro-ras004-test-[a-f0-9]{12}$/.test(process.env.RAS002_TEST_PROJECT??'')
    ||process.env.PGHOST!=='db'||process.env.PGDATABASE!=='rastro_ras002_test')throw new Error('Contenedor/base aislados obligatorios.');
type ChildEvent={event:string;pid:number;code?:number;signal?:string};
function observed(server:ChildProcess) {
  const events:ChildEvent[]=[];
  server.on('message',value=>{if(value&&typeof value==='object'&&'event' in value)events.push(value as ChildEvent);});
  return async(event:string,pid?:number,timeout=5000)=>{
    const deadline=performance.now()+timeout;
    while(performance.now()<deadline){
      const found=events.find(value=>value.event===event&&(pid===undefined||value.pid===pid));
      if(found)return found;
      if(server.exitCode!==null||server.signalCode)throw new Error('El servidor compilado terminó antes de '+event);
      await delay(10);
    }
    throw new Error('No llegó el evento '+event+' antes del plazo.');
  };
}

test('desconexión HTTP real contra compilado: recoge hijo, no guarda y permite otra publicación',{timeout:180000},async()=>{
  const pool=new Pool({password:process.env.POSTGRES_PASSWORD});
  const env:NodeJS.ProcessEnv={...process.env,NODE_ENV:'production',NEXT_DIST_DIR:'.next-photos-http'};
  const base='http://127.0.0.1:3001',folder=path.join(process.env.PRIVATE_IMAGES_DIR!,'photos');
  let server:ChildProcess|undefined;
  let request:ReturnType<typeof httpRequest>|undefined;
  let output='';
  try{
    await migrate(pool);
    // Compilación independiente de la instancia dev del contenedor de pruebas.
    execFileSync(process.execPath,['node_modules/next/dist/bin/next','build'],{env,timeout:150000,stdio:'inherit'});
    const auth=createAuth(pool,{BETTER_AUTH_SECRET:process.env.BETTER_AUTH_SECRET}),ctx=await auth.$context;
    const user=await ctx.internalAdapter.createUser({name:'Synthetic HTTP disconnect',email:'photo-http-disconnect@example.test',emailVerified:true},{method:'oauth',oauth:{providerId:'google'}});
    await ctx.internalAdapter.createAccount({userId:user.id,providerId:'google',accountId:'synthetic-http-disconnect'});
    const session=await ctx.internalAdapter.createSession(user.id,false);assert(session);
    const cookie=ctx.authCookies.sessionToken.name+'='+encodeURIComponent(session.token+'.'+await makeSignature(session.token,process.env.BETTER_AUTH_SECRET!));
    assert.equal((await authAccess(pool,auth).resolve(new Headers({cookie}))).state,'active');
    server=fork('scripts/server.mjs',['--hostname','127.0.0.1','--port','3001'],{
      env,execArgv:['--import',pathToFileURL(path.resolve('tests/helpers/photo-child-observer.mjs')).href],silent:true,
    });
    server.stdout!.on('data',chunk=>{output+=String(chunk);});
    server.stderr!.on('data',chunk=>{output+=String(chunk);});
    const event=observed(server);
    const deadline=performance.now()+20000;
    let ready=false;
    while(performance.now()<deadline){
      if(server.exitCode!==null)throw new Error('Fallo al arrancar: '+output);
      if(output.includes('Rastro: entrada HTTP disponible')){ready=true;break;}
      await delay(20);
    }
    assert(ready,'El compilado no llegó a escuchar. '+output);
    assert.equal((await fetch(base+'/api/health')).status,200);
    const image=await sharp({create:{width:800,height:400,channels:3,background:'#315d47'}}).jpeg().toBuffer();
    const draft={species:'Perro',description:'Desconexión HTTP sintética',position:{longitude:2.18,latitude:41.38},event:{kind:'unknown'}};
    const form=new FormData();form.set('payload',JSON.stringify(draft));form.set('photo',new Blob([new Uint8Array(image)]),'synthetic.jpg');
    const encoded=new Request(base+'/api/losses',{method:'POST',body:form});
    const body=Buffer.from(await encoded.arrayBuffer());
    const headers={cookie,origin:'http://localhost:3000','content-type':encoded.headers.get('content-type')!,'content-length':String(body.length)};
    const snapshot=async()=>{
      const rows=[];
      for(const table of ['notice','animal_case','private_location','notice_photo'])rows.push((await pool.query('SELECT count(*)::int AS n FROM '+table)).rows[0].n);
      const files=await readdir(folder).catch((error:NodeJS.ErrnoException)=>{if(error.code==='ENOENT')return [];throw error;});
      return {rows,files:files.sort()};
    };
    const before=await snapshot();
    let responded=false;
    request=httpRequest(base+'/api/losses',{method:'POST',headers},response=>{responded=true;response.resume();});
    request.on('error',()=>{}); // ECONNRESET es esperado al cerrar nuestro cliente.
    request.end(body);
    const child=await event('photo-paused');
    assert.equal(responded,false);
    const status=await readFile('/proc/'+child.pid+'/status','utf8');assert.match(status,/State:\s+T/);
    const cmdline=await readFile('/proc/'+child.pid+'/cmdline','utf8');assert(cmdline.includes('scripts/process-photo.mjs'));
    // La reserva del servidor real está ocupada mientras el hijo permanece pausado.
    assert.equal((await fetch(base+'/api/losses',{method:'POST',headers,body})).status,503);
    const clientClosed=new Promise<void>(resolve=>request!.once('close',()=>resolve()));
    const disconnectedAt=performance.now();
    request.destroy(); // Cierre TCP real; no se aborta ningún Request del controlador.
    await clientClosed;
    const closed=await event('photo-closed',child.pid);
    const elapsed=Math.round(performance.now()-disconnectedAt);
    assert.equal(closed.signal,'SIGKILL');
    assert(elapsed<5000,'La cancelación no debe depender del timeout de 10 s.');
    await assert.rejects(readFile('/proc/'+child.pid+'/status'),{code:'ENOENT'});
    const children=await readFile('/proc/'+server.pid+'/task/'+server.pid+'/children','utf8');
    assert(!children.trim().split(/\s+/).includes(String(child.pid)),'El hijo no puede quedar zombi.');
    assert.deepEqual(await snapshot(),before,'La desconexión no puede crear aviso, caso, posición, referencia ni archivo.');
    const response=await fetch(base+'/api/losses',{method:'POST',headers,body});assert.equal(response.status,201,await response.text().then(text=>text));
    const after=await snapshot();assert.deepEqual(after.rows,before.rows.map(n=>n+1));assert.equal(after.files.length,before.files.length+1);
    assert(!/unhandledRejection|uncaughtException/.test(output),output);
    console.log('PHOTO_REAL_HTTP_DISCONNECT',JSON.stringify({compiled:true,transport:'TCP HTTP',childPid:child.pid,closedSignal:closed.signal,collected:true,disconnectToCloseMs:elapsed,noPartialData:true,nextPublication:201}));
  }finally{
    request?.destroy();
    if(server&&server.exitCode===null&&!server.signalCode){
      server.send('cleanup-photo-children');
      await delay(20);
      const exited=once(server,'exit');server.kill('SIGTERM');
      const timer=setTimeout(()=>server?.kill('SIGKILL'),3000);
      try{await exited;}finally{clearTimeout(timer);}
    }
    await pool.end();
  }
});
