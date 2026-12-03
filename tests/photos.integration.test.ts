import assert from 'node:assert/strict';
import { test } from 'node:test';
import { getEventListeners } from 'node:events';
import { request as httpRequest } from 'node:http';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createHash } from 'node:crypto';
import { mkdtemp,copyFile,rmdir,readFile,readdir,writeFile,utimes,symlink,unlink,chmod,lstat } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { Pool,type PoolClient } from 'pg';
import sharp from 'sharp';
import { makeSignature } from 'better-auth/crypto';
import { createAuth } from '../src/server/auth/auth.ts';
import { authAccess } from '../src/server/auth/access.ts';
import { migrate } from '../src/server/model/migrate.ts';
import { lossStore } from '../src/server/model/losses.ts';
import { createTestAccount } from './helpers/accounts.ts';
import { withPhotoProcessing,PhotoError,assertPhotoActive } from '../src/server/photos/processor.ts';
import { noticeHttp } from '../src/server/notices/http.ts';
import { publishPhoto,cleanPhotos,photoResponse } from '../src/server/photos/files.ts';

if(!/^rastro-ras004-test-[a-f0-9]{12}$/.test(process.env.RAS002_TEST_PROJECT??'')||process.env.PGHOST!=='db'||process.env.PGDATABASE!=='rastro_ras002_test')throw new Error('Contenedor/base aislados obligatorios.');
const pool=new Pool({password:process.env.POSTGRES_PASSWORD,max:5}),root=process.env.PRIVATE_IMAGES_DIR!,folder=path.join(root,'photos');
const draft={species:'Perro',description:'Fotografía sintética',position:{longitude:2.180012345,latitude:41.380012345},event:{kind:'unknown' as const}};
const hash=(data:Buffer)=>createHash('sha256').update(data).digest('hex');
const count=async()=>(await pool.query('SELECT count(*)::int n FROM notice')).rows[0].n;
const files=async()=>await readdir(folder).catch(()=>[] as string[]);
function faultPool(mode:'before'|'after'|'unavailable'|'pause',wait?:()=>Promise<void>):Pool {
  let fault=false;
  return new Proxy(pool,{get(target,prop){
    if(prop==='connect')return async()=>{
      const client=await target.connect();
      return new Proxy(client,{get(c,key){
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
test('fotografías: HTTP, SQL, disco, limpieza y persistencia en Docker aislado',async t=>{
  try{
    const previous=await mkdtemp(path.join(tmpdir(),'rastro-finding-upgrade-'));
    try{
      for(const file of ['0001_ras002.sql','0002_ras003_auth.sql','0003_notice_photo.sql'])await copyFile('migrations/'+file,path.join(previous,file));
      await migrate(pool,pathToFileURL(previous+path.sep));
    }finally{for(const file of ['0001_ras002.sql','0002_ras003_auth.sql','0003_notice_photo.sql'])await unlink(path.join(previous,file));await rmdir(previous);}
    const owner=await createTestAccount(pool,'Autor de fotografía');
    const input=await sharp({create:{width:800,height:400,channels:3,background:'#315d47'}}).jpeg().withExif({IFD0:{Artist:'PRIVATE-EXIF'},IFD3:{GPSLatitudeRef:'N',GPSLatitude:'41/1 0/1 0/1'}}).toBuffer();
    const treated=await withPhotoProcessing(process=>process(input));
    let id='';
    await t.test('nueva migración y pérdida anterior conservada; una imagen por aviso',async()=>{
      const without=await lossStore(pool).create(owner,draft);assert.equal((await photoResponse(pool,without)).status,404);
      id=await publishPhoto(pool,owner,draft,treated);
      const before=(await pool.query('SELECT to_jsonb(n) n,to_jsonb(c) c,to_jsonb(p) p,to_jsonb(f) f FROM notice n JOIN animal_case c ON c.notice_id=n.id JOIN private_location p ON p.notice_id=n.id JOIN notice_photo f ON f.notice_id=n.id WHERE n.id=$1',[id])).rows[0];
      await migrate(pool);await migrate(pool);
      assert.equal((await pool.query('SELECT count(*)::int n FROM rastro_migration')).rows[0].n,5);
      const after=(await pool.query('SELECT to_jsonb(n) n,to_jsonb(c) c,to_jsonb(p) p,to_jsonb(f) f FROM notice n JOIN animal_case c ON c.notice_id=n.id JOIN private_location p ON p.notice_id=n.id JOIN notice_photo f ON f.notice_id=n.id WHERE n.id=$1',[id])).rows[0];assert.deepEqual(after,before);
      const row=(await pool.query('SELECT * FROM notice_photo WHERE notice_id=$1',[id])).rows[0];
      await assert.rejects(pool.query('INSERT INTO notice_photo SELECT * FROM notice_photo WHERE notice_id=$1',[id]),{code:'23505'});
      assert.equal(row.format,'webp');assert.equal(row.width,800);assert.equal(row.height,400);
      const response=await photoResponse(pool,id),data=Buffer.from(await response.arrayBuffer());assert.equal(hash(data),hash(treated.data));
      const meta=await sharp(data).metadata();assert.equal(meta.exif,undefined);assert(!data.includes(Buffer.from('PRIVATE-EXIF')));
      assert.equal((await lstat(path.join(folder,row.storage_key+'.webp'))).mode&0o777,0o600);
    });
    await t.test('HTTP multipart auténtico, sesión, permisos, URL directa/HEAD y visibilidad',async()=>{
      const auth=createAuth(pool,{BETTER_AUTH_SECRET:process.env.BETTER_AUTH_SECRET}),ctx=await auth.$context;
      const user=await ctx.internalAdapter.createUser({name:'Private synthetic',email:'photo@example.test',emailVerified:true},{method:'oauth',oauth:{providerId:'google'}});
      await ctx.internalAdapter.createAccount({userId:user.id,providerId:'google',accountId:'synthetic-photo'});
      const session=await ctx.internalAdapter.createSession(user.id,false);assert(session);
      const cookie=ctx.authCookies.sessionToken.name+'='+encodeURIComponent(session.token+'.'+await makeSignature(session.token,process.env.BETTER_AUTH_SECRET!));
      const access=await authAccess(pool,auth).resolve(new Headers({cookie}));assert(access.state==='active');
      const form=()=>{const f=new FormData();f.set('payload',JSON.stringify(draft));f.set('photo',new Blob([new Uint8Array(input)]),'private-name.jpg');return f;};
      const post=(headers:Record<string,string>)=>fetch('http://127.0.0.1:3000/api/losses',{method:'POST',headers,body:form()});
      assert.equal((await post({origin:'http://localhost:3000'})).status,401);
      assert.equal((await post({cookie,origin:'https://invalid.example'})).status,403);
      const published=await post({cookie,origin:'http://localhost:3000'});assert.equal(published.status,201,await published.clone().text());const {id:httpId}=await published.json();
      assert.equal((await pool.query('SELECT author_id FROM notice WHERE id=$1',[httpId])).rows[0].author_id,access.account.id);
      const before=await count(),oldFiles=await files();
      const oversized=form();oversized.set('photo',new Blob([new Uint8Array(10_000_001)]),'large.jpg');
      assert.equal((await fetch('http://127.0.0.1:3000/api/losses',{method:'POST',headers:{cookie,origin:'http://localhost:3000'},body:oversized})).status,413);
      const invalid=form();invalid.set('photo',new Blob(['not-an-image']),'false.jpg');
      assert.equal((await fetch('http://127.0.0.1:3000/api/losses',{method:'POST',headers:{cookie,origin:'http://localhost:3000'},body:invalid})).status,400);
      assert.equal(await count(),before);assert.deepEqual(await files(),oldFiles);
      const exact=form(),padded=Buffer.alloc(10_000_000);input.copy(padded);exact.set('photo',new Blob([new Uint8Array(padded)]),'exact.jpg');
      assert.equal((await fetch('http://127.0.0.1:3000/api/losses',{method:'POST',headers:{cookie,origin:'http://localhost:3000'},body:exact})).status,201);
      const upload=new Request('http://127.0.0.1:3000/api/losses',{method:'POST',body:form()}),body=Buffer.from(await upload.arrayBuffer());
      let sender!:ReturnType<typeof httpRequest>;
      const slow=new Promise<number>((resolve,reject)=>{
        sender=httpRequest('http://127.0.0.1:3000/api/losses',{method:'POST',headers:{cookie,origin:'http://localhost:3000','content-type':upload.headers.get('content-type')!,'content-length':String(body.length)}},response=>{response.resume();response.on('end',()=>resolve(response.statusCode!));});sender.on('error',reject);sender.write(body.subarray(0,1));
      });
      await new Promise(resolve=>setTimeout(resolve,200));
      try{const busy=await post({cookie,origin:'http://localhost:3000'});assert.equal(busy.status,503);assert.equal(busy.headers.get('retry-after'),'1');}finally{sender.end(body.subarray(1));}
      assert.equal(await slow,201);
      const url='http://127.0.0.1:3000/api/losses/'+httpId+'/image';
      for(const headers of [new Headers(),new Headers({cookie})]){
        const response=await fetch(url,{headers});assert.equal(response.status,200);assert.equal(response.headers.get('content-type'),'image/webp');assert.equal(response.headers.get('cache-control'),'no-store');assert.equal(response.headers.get('x-content-type-options'),'nosniff');
        assert.equal((await sharp(Buffer.from(await response.arrayBuffer())).metadata()).exif,undefined);
      }
      assert.equal((await fetch(url,{method:'HEAD'})).status,200);
      const html=await(await fetch('http://127.0.0.1:3000/avisos/'+httpId)).text();assert(html.includes('/image'));assert(!html.includes('private-name.jpg'));assert(!html.includes(String(draft.position.latitude)));
      await pool.query("UPDATE animal_case SET state='closed',closed_at=now() WHERE notice_id=$1",[httpId]);assert.equal((await fetch(url)).status,200);
      await pool.query("UPDATE local_account SET role='admin' WHERE id=$1",[access.account.id]);
      await pool.query("UPDATE notice SET visibility='hidden' WHERE id=$1",[httpId]);
      for(const method of ['GET','HEAD'])assert.equal((await fetch(url,{method,headers:{cookie}})).status,404);
      assert.equal((await fetch('http://127.0.0.1:3000/api/losses/'+randomUUID()+'/image')).status,404);
      await pool.query("UPDATE local_account SET state='suspended' WHERE id=(SELECT author_id FROM notice WHERE id=$1)",[httpId]);
      assert.equal((await post({cookie,origin:'http://localhost:3000'})).status,403);
    });
    await t.test('hallazgo con foto: multipart, tipo, rutas exclusivas y visibilidad',async()=>{
      const auth=createAuth(pool,{BETTER_AUTH_SECRET:process.env.BETTER_AUTH_SECRET}),ctx=await auth.$context;
      const user=await ctx.internalAdapter.createUser({name:'Finding synthetic',email:'finding-photo@example.test',emailVerified:true},{method:'oauth',oauth:{providerId:'google'}});
      await ctx.internalAdapter.createAccount({userId:user.id,providerId:'google',accountId:'finding-photo'});const session=await ctx.internalAdapter.createSession(user.id,false);assert(session);
      const cookie=ctx.authCookies.sessionToken.name+'='+encodeURIComponent(session.token+'.'+await makeSignature(session.token,process.env.BETTER_AUTH_SECRET!));
      const form=(bad=false)=>{const f=new FormData();f.set('payload',JSON.stringify({...draft,kind:'finding'}));f.set('photo',new Blob([new Uint8Array(bad?Buffer.from('bad'):input)]),'finding.jpg');return f;};
      const before=await count();assert.equal((await fetch('http://127.0.0.1:3000/api/cases',{method:'POST',headers:{cookie,origin:'http://localhost:3000'},body:form(true)})).status,400);assert.equal(await count(),before);
      const response=await fetch('http://127.0.0.1:3000/api/cases',{method:'POST',headers:{cookie,origin:'http://localhost:3000'},body:form()});assert.equal(response.status,201);const {id}=await response.json();
      const get=(route:string,method='GET')=>fetch('http://127.0.0.1:3000'+route,{method});
      assert.equal((await (await get('/api/cases/'+id)).json()).case_kind,'finding');
      const image=await get('/api/cases/'+id+'/image');assert.equal(image.status,200);const metadata=await sharp(Buffer.from(await image.arrayBuffer())).metadata();assert.equal(metadata.exif,undefined);
      assert.equal((await get('/api/cases/'+id+'/image','HEAD')).status,200);
      for(const method of ['GET','HEAD'])assert.equal((await get('/api/losses/'+id+'/image',method)).status,404);
      assert.equal((await get('/api/losses/'+id)).status,404);
      await pool.query("UPDATE animal_case SET state='closed',closed_at=now() WHERE notice_id=$1",[id]);assert.equal((await get('/api/cases/'+id+'/image')).status,200);
      await pool.query("UPDATE notice SET visibility='hidden' WHERE id=$1",[id]);for(const method of ['GET','HEAD'])assert.equal((await get('/api/cases/'+id+'/image',method)).status,404);
    });
    await t.test('disco no escribible y fallo SQL no confirman ni dejan filas/archivos parciales',async()=>{
      const before=await count(),original=await files();await chmod(folder,0o500);
      try{await assert.rejects(publishPhoto(pool,owner,draft,treated));}finally{await chmod(folder,0o700);}
      assert.equal(await count(),before);assert.deepEqual(await files(),original);
      await pool.query("CREATE FUNCTION photo_fail() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'synthetic'; END $$; CREATE TRIGGER photo_fail BEFORE INSERT ON notice_photo FOR EACH ROW EXECUTE FUNCTION photo_fail()");
      try{await assert.rejects(publishPhoto(pool,owner,draft,treated));}finally{await pool.query('DROP TRIGGER photo_fail ON notice_photo; DROP FUNCTION photo_fail()');}
      assert.equal(await count(),before);assert.deepEqual(await files(),original);
    });
    await t.test('COMMIT incierto: conserva referencia confirmada y no borra si SQL no permite decidir',async()=>{
      let before=await count(),original=await files();
      await assert.rejects(publishPhoto(faultPool('before'),owner,draft,treated));assert.equal(await count(),before);assert.deepEqual(await files(),original);
      await assert.rejects(publishPhoto(faultPool('after'),owner,draft,treated));assert.equal(await count(),before+1);
      const referenced=(await pool.query('SELECT storage_key FROM notice_photo')).rows;for(const row of referenced)assert((await files()).includes(row.storage_key+'.webp'));
      before=await count();original=await files();await assert.rejects(publishPhoto(faultPool('unavailable'),owner,draft,treated));assert.equal(await count(),before);
      assert.equal((await files()).length,original.length+1);
    });
    await t.test('cancelar durante COMMIT incierto no borra la imagen confirmada',async()=>{
      const controller=new AbortController(),before=await count(),original=await files();
      const faulty=faultPool('after',async()=>{controller.abort();});
      await assert.rejects(withPhotoProcessing(()=>publishPhoto(faulty,owner,draft,treated),controller.signal),(e:unknown)=>e instanceof Error&&!(e instanceof DOMException&&e.name==='AbortError'));
      assert.equal(controller.signal.aborted,true);assert.equal(await count(),before+1);
      const added=(await files()).filter(file=>!original.includes(file));assert.equal(added.length,1);
      const row=(await pool.query('SELECT notice_id FROM notice_photo WHERE storage_key=$1',[added[0].replace(/\.webp$/,'')])).rows[0];assert(row);
      assert.equal(hash(Buffer.from(await(await photoResponse(pool,row.notice_id)).arrayBuffer())),hash(treated.data));
      assert.equal(await withPhotoProcessing(async()=>true),true);
    });
    await t.test('limpieza: simulación, >24 horas, referencias ocultas/cerradas, enlaces y archivos ajenos',async()=>{
      const old=new Date(Date.now()-25*3600_000),orphan=randomUUID()+'.webp',fresh=randomUUID()+'.webp',link=randomUUID()+'.webp';
      await writeFile(path.join(folder,orphan),treated.data);await utimes(path.join(folder,orphan),old,old);
      await writeFile(path.join(folder,fresh),treated.data);await writeFile(path.join(folder,'keep.txt'),'foreign');
      await symlink(path.join(folder,'keep.txt'),path.join(folder,link));
      for(const row of (await pool.query('SELECT storage_key FROM notice_photo')).rows)await utimes(path.join(folder,row.storage_key+'.webp'),old,old);
      const cli=execFileSync(process.execPath,['--conditions=react-server','scripts/clean-photos.ts'],{encoding:'utf8'});assert.equal(JSON.parse(cli).apply,false);
      const before=await files(),dry=await cleanPhotos(pool);assert(dry.candidates.some(c=>c.file===orphan));assert(!dry.candidates.some(c=>c.file===fresh||c.file===link));assert.deepEqual(await files(),before);
      await cleanPhotos(pool,true);assert(!(await files()).includes(orphan));assert((await files()).includes(fresh));assert((await files()).includes(link));assert((await files()).includes('keep.txt'));
      for(const row of (await pool.query('SELECT storage_key FROM notice_photo')).rows)assert((await files()).includes(row.storage_key+'.webp'));
      assert.equal((await cleanPhotos(pool,true)).candidates.length,0);
    });
    await t.test('publicación activa bloquea limpieza; publicaciones concurrentes no cruzan archivos',async()=>{
      let release!:()=>void;const wait=new Promise<void>(resolve=>{release=resolve;});
      const active=publishPhoto(faultPool('pause',()=>wait),owner,draft,treated);
      // Esperar a que se haya escrito la foto; la transacción mantiene su bloqueo compartido.
      let ready=false;for(let i=0;i<100;i++){const q=await pool.query("SELECT 1 FROM pg_locks WHERE locktype='advisory' AND classid=25831 AND objid=4 AND mode='ShareLock'");if(q.rowCount){ready=true;break;}await new Promise(r=>setTimeout(r,10));}assert(ready);
      try{await assert.rejects(cleanPhotos(pool,true),PhotoError);}finally{release();}
      await active;
      const otherInput=await sharp({create:{width:400,height:800,channels:3,background:'#922e28'}}).png().toBuffer();
      const other=await withPhotoProcessing(process=>process(otherInput));assert.notEqual(hash(other.data),hash(treated.data));
      const expected=[treated,other],drafts=[{...draft,description:'Primera imagen concurrente'},{...draft,description:'Segunda imagen concurrente'}];
      const ids=await Promise.all(expected.map((photo,i)=>publishPhoto(pool,owner,drafts[i],photo)));assert.notEqual(...ids as [string,string]);
      const keys=[];
      for(const [i,notice] of ids.entries()){
        const row=(await pool.query('SELECT n.description,p.storage_key,p.width,p.height FROM notice n JOIN notice_photo p ON p.notice_id=n.id WHERE n.id=$1',[notice])).rows[0];
        assert.equal(row.description,drafts[i].description);assert.equal(row.width,expected[i].width);assert.equal(row.height,expected[i].height);keys.push(row.storage_key);
        const bytes=Buffer.from(await(await photoResponse(pool,notice)).arrayBuffer());assert.equal(hash(bytes),hash(expected[i].data));
        const metadata=await sharp(bytes).metadata();assert.equal(metadata.width,expected[i].width);assert.equal(metadata.height,expected[i].height);
      }
      assert.equal(new Set(keys).size,2);
    });
    await t.test('archivo ausente/symlink y SQL caído: falla cerrado sin revelar ni borrar',async()=>{
      const key=(await pool.query('SELECT storage_key FROM notice_photo WHERE notice_id=$1',[id])).rows[0].storage_key,file=path.join(folder,key+'.webp');
      const data=await readFile(file);await unlink(file);await assert.rejects(photoResponse(pool,id));
      await symlink(path.join(folder,'keep.txt'),file);await assert.rejects(photoResponse(pool,id));await unlink(file);await writeFile(file,data,{mode:0o600});
      const broken=new Pool({host:'127.0.0.1',port:1,connectionTimeoutMillis:200,password:'synthetic'}),before=await files();
      try{await assert.rejects(cleanPhotos(broken,true));}finally{await broken.end();}assert.deepEqual(await files(),before);
    });
    await t.test('persistencia: migración repetida conserva referencias y copia; marca para recreación',async()=>{
      const before=await pool.query('SELECT * FROM notice_photo ORDER BY notice_id');await migrate(pool);assert.deepEqual((await pool.query('SELECT * FROM notice_photo ORDER BY notice_id')).rows,before.rows);
      const rows=[];for(const row of before.rows)rows.push({id:row.notice_id,key:row.storage_key,hash:hash(await readFile(path.join(folder,row.storage_key+'.webp')))});
      await writeFile(path.join(root,'.photos-persistence.json'),JSON.stringify(rows),{mode:0o600});
    });
    await t.test('l?mites reales de tratamiento con 50 MP en los recursos Docker actuales',async()=>{
      const cgroup=async(name:string)=>await readFile('/sys/fs/cgroup/'+name,'utf8').then(v=>v.trim()).catch(()=>null);
      const samples=[];
      for(const kind of ['uniform','detail']){
        let input:Buffer;
        if(kind==='uniform')input=await sharp({create:{width:10000,height:5000,channels:3,background:'#315d47'}}).jpeg().toBuffer();
        else{const raw=Buffer.alloc(50_000_000);let seed=7;for(let i=0;i<raw.length;i++){seed=(Math.imul(seed,1664525)+1013904223)|0;raw[i]=seed>>>24;}input=await sharp(raw,{raw:{width:10000,height:5000,channels:1}}).jpeg({quality:10}).toBuffer();}
        assert(input.length<=10_000_000);let peak=0;
        const timer=setInterval(()=>{void cgroup('memory.current').then(v=>{peak=Math.max(peak,Number(v)||0);});},10);
        const start=performance.now();try{const photo=await withPhotoProcessing(process=>process(input));assert.equal(photo.width,2048);assert.equal(photo.height,1024);samples.push({kind,inputBytes:input.length,outputBytes:photo.data.length,milliseconds:Math.round(performance.now()-start),containerMemorySamplePeakBytes:peak});}finally{clearInterval(timer);}
      }
      console.log('PHOTO_DOCKER_BENCHMARK',JSON.stringify({memoryMax:await cgroup('memory.max'),cpuMax:await cgroup('cpu.max'),samples}));
    });
    await t.test('cancelación del Request/controlador: recoge al hijo, evita guardado y libera solo tras close',async()=>{
      const auth=createAuth(pool,{BETTER_AUTH_SECRET:process.env.BETTER_AUTH_SECRET}),ctx=await auth.$context;
      const user=await ctx.internalAdapter.createUser({name:'Synthetic cancellation',email:'photo-cancel@example.test',emailVerified:true},{method:'oauth',oauth:{providerId:'google'}});
      await ctx.internalAdapter.createAccount({userId:user.id,providerId:'google',accountId:'synthetic-photo-cancel'});
      const session=await ctx.internalAdapter.createSession(user.id,false);assert(session);
      const cookie=ctx.authCookies.sessionToken.name+'='+encodeURIComponent(session.token+'.'+await makeSignature(session.token,process.env.BETTER_AUTH_SECRET!));
      assert.equal((await authAccess(pool,auth).resolve(new Headers({cookie}))).state,'active');
      const controller=new AbortController(),form=new FormData();form.set('payload',JSON.stringify(draft));form.set('photo',new Blob([new Uint8Array(input)]),'synthetic.jpg');
      const request=new Request('http://localhost:3000/api/losses',{method:'POST',headers:{cookie,origin:'http://localhost:3000'},body:form,signal:controller.signal});
      const before=await count(),original=await files(),unhandled:unknown[]=[];
      const error=(reason:unknown)=>{unhandled.push(reason);};process.on('unhandledRejection',error);
      try{
        const running=noticeHttp(pool,auth).publish(request);let child=0;
        for(let i=0;i<100&&!child;i++){const children=(await readFile('/proc/'+process.pid+'/task/'+process.pid+'/children','utf8')).trim().split(/\s+/).filter(Boolean);if(children.length){assert.equal(children.length,1);child=Number(children[0]);}else await new Promise(r=>setTimeout(r,20));}
        assert(child);process.kill(child,'SIGSTOP');controller.abort();controller.abort();
        await assert.rejects(withPhotoProcessing(async()=>true),(e:unknown)=>e instanceof PhotoError&&e.status===503);
        const response=await running;assert.equal(response.status,400);assert.match((await response.json()).error,/cancelado/);
        assert.throws(()=>process.kill(child,0));assert.equal(getEventListeners(request.signal,'abort').length,0);
        assert.equal(await count(),before);assert.deepEqual(await files(),original);
        assert.equal(await withPhotoProcessing(async()=>true),true);
        await new Promise(resolve=>setImmediate(resolve));assert.deepEqual(unhandled,[]);
      }finally{process.removeListener('unhandledRejection',error);}
      // Cancelación una vez tratado, todavía antes de comenzar la fase de guardado.
      const after=new AbortController();
      await assert.rejects(withPhotoProcessing(async process=>{const photo=await process(input);after.abort();assertPhotoActive(after.signal);return publishPhoto(pool,owner,draft,photo);},after.signal),(e:unknown)=>e instanceof DOMException&&e.name==='AbortError');
      assert.equal(await count(),before);assert.deepEqual(await files(),original);
      const success=new AbortController();assert.equal((await withPhotoProcessing(process=>process(input),success.signal)).width,treated.width);
      assert.equal(getEventListeners(success.signal,'abort').length,0);
      let release!:()=>void;const barrier=new Promise<void>(resolve=>{release=resolve;});const next=withPhotoProcessing(async()=>{await barrier;return true;});success.abort();
      try{await assert.rejects(withPhotoProcessing(async()=>false),PhotoError);}finally{release();}assert.equal(await next,true);
    });
    await t.test('plazo duro de 10 s: termina un hijo bloqueado y libera la reserva',async()=>{
      const controller=new AbortController();
      const start=performance.now(),running=withPhotoProcessing(async process=>publishPhoto(pool,owner,draft,await process(input)),controller.signal);
      const children=(await readFile('/proc/'+process.pid+'/task/'+process.pid+'/children','utf8')).trim().split(/\s+/).filter(Boolean);assert.equal(children.length,1);const child=Number(children[0]);
      process.kill(child,'SIGSTOP');
      assert.equal((await pool.query("SELECT count(*)::int n FROM pg_stat_activity WHERE datname=current_database() AND state='idle in transaction'")).rows[0].n,0);
      await assert.rejects(running,(e:unknown)=>e instanceof PhotoError&&e.status===503&&e.message.includes('10 segundos'));
      const elapsed=performance.now()-start;assert(elapsed>=9900&&elapsed<13000,`plazo real ${elapsed}`);assert.throws(()=>process.kill(child,0));
      assert.equal(getEventListeners(controller.signal,'abort').length,0);
      assert.equal(await withPhotoProcessing(async()=>true),true);console.log('PHOTO_TIMEOUT_MS',Math.round(elapsed));
    });
  }finally{await pool.end();}
});
