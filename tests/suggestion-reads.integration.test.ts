import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdir } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import sharp from 'sharp';
import { chromium } from 'playwright-core';
import { makeSignature } from 'better-auth/crypto';
import { createAuth } from '../src/server/auth/auth.ts';
import { authAccess } from '../src/server/auth/access.ts';
import { caseStore } from '../src/server/model/cases.ts';
import { migrate } from '../src/server/model/migrate.ts';
import { setNoticeVisibility } from '../src/server/model/suggestions.ts';
import { suggestionReadStore } from '../src/server/model/suggestion-reads.ts';
import { suggestionHttp } from '../src/server/notices/suggestion-http.ts';
import { createNoticeLimits } from '../src/server/notices/limits.ts';
import type { NotificationResults } from '../src/shared/suggestions.ts';
if(!/^rastro-ras004-test-[a-f0-9]{12}$/.test(process.env.RAS002_TEST_PROJECT??'')||process.env.PGHOST!=='127.0.0.1'||process.env.PGDATABASE!=='rastro_ras002_test')throw new Error('Base aislada obligatoria.');
const base=process.env.RAS003_HTTP_URL!;
if(!/^http:\/\/127\.0\.0\.1:\d+$/.test(base))throw new Error('Servidor aislado obligatorio.');
const pool=new Pool({password:process.env.POSTGRES_PASSWORD}),store=caseStore(pool),reads=suggestionReadStore(pool);
const auth=createAuth(pool,{BETTER_AUTH_SECRET:process.env.RAS003_TEST_SECRET});
const draft={species:'Perro',description:'Descripción sintética privada',position:{longitude:2.180012345,latitude:41.380012345},event:{kind:'unknown' as const}};
const snapshot=async()=>JSON.stringify((await pool.query(`SELECT
 (SELECT jsonb_agg(to_jsonb(s) ORDER BY id) FROM suggestion s) s,
 (SELECT jsonb_agg(to_jsonb(e) ORDER BY suggestion_id,loss_revision,candidate_revision) FROM suggestion_evaluation e) e,
 (SELECT jsonb_agg(to_jsonb(n) ORDER BY id) FROM suggestion_notification n) n`)).rows);
test('RAS-007 consulta privada HTTP/SQL e interfaz aisladas', {timeout:180000},async t=>{
 try{
  await migrate(pool);const ctx=await auth.$context;
  async function actor(label:string){
   const user=await ctx.internalAdapter.createUser({name:label,email:label+'@example.test',emailVerified:true},{method:'oauth',oauth:{providerId:'google'}});
   await ctx.internalAdapter.createAccount({userId:user.id,providerId:'google',accountId:'synthetic-'+label});
   const session=await ctx.internalAdapter.createSession(user.id,false);assert(session);
   const value=encodeURIComponent(session.token+'.'+await makeSignature(session.token,process.env.RAS003_TEST_SECRET!));
   const cookie=ctx.authCookies.sessionToken.name+'='+value;
   const resolved=await authAccess(pool,auth).resolve(new Headers({cookie}));assert(resolved.state==='active');
   return {id:resolved.account.id,cookie,value};
  }
  const a=await actor('ras007-a'),b=await actor('ras007-b'),admin=await actor('ras007-admin'),suspended=await actor('ras007-suspended');
  await pool.query("UPDATE local_account SET role='admin' WHERE id=$1",[admin.id]);
  await pool.query("UPDATE local_account SET state='suspended' WHERE id=$1",[suspended.id]);
  const loss=await store.create(a.id,{...draft,kind:'loss'}),sighting=await store.createSighting(b.id,{...draft,kind:'sighting'});
  const form=new FormData();form.set('payload',JSON.stringify({...draft,kind:'finding'}));
  const png=await sharp({create:{width:40,height:30,channels:3,background:'#315d47'}}).png().toBuffer();
  form.set('photo',new Blob([png],{type:'image/png'}),'fixture.png');
  const published=await fetch(base+'/api/cases',{method:'POST',headers:{cookie:b.cookie,origin:'http://localhost:3000'},body:form});assert.equal(published.status,201,await published.clone().text());
  const finding=(await published.json()).id as string;
  const pair=async(id:string)=>(await pool.query('SELECT id FROM suggestion WHERE loss_id=$1 AND candidate_id=$2',[loss,id])).rows[0].id as string;
  const relation=await pair(finding),seen=await pair(sighting);
  const url='/api/cases/'+loss+'/suggestions';
  const get=(path:string,cookie=a.cookie,headers:Record<string,string>={})=>fetch(base+path,{headers:{cookie,...headers}});
  const json=async(path:string,cookie=a.cookie)=>{const r=await get(path,cookie);assert.equal(r.status,200,await r.clone().text());assert.equal(r.headers.get('cache-control'),'no-store');assert(r.headers.get('vary')?.toLowerCase().includes('cookie'));return r.json();};
  await t.test('matriz por tipo, autor, cuenta y destinatario; IDs ajenos',async()=>{
   assert.equal((await json(url)).items.length,2);
   assert.equal((await json('/api/cases/'+finding+'/suggestions',b.cookie)).items[0].related.id,loss);
   for(const cookie of [b.cookie,admin.cookie]){assert.equal((await get(url,cookie)).status,404);assert.equal((await get(url+'/'+relation,cookie)).status,404);}
   assert.equal((await get('/api/cases/'+sighting+'/suggestions',b.cookie)).status,404);
   assert.equal((await get('/api/cases/'+finding+'/suggestions/'+seen,b.cookie)).status,404);
   assert.equal((await get(url,'')).status,401);assert.equal((await get(url,suspended.cookie)).status,403);
   assert.equal((await json('/api/notifications',admin.cookie)).items.length,0);
   const notifications=await json('/api/notifications') as NotificationResults;
   assert.equal(notifications.items.length,2);
   assert.equal((await get('/api/notifications/'+notifications.items[0].id,b.cookie)).status,404);
   assert.equal((await get('/api/notifications/'+randomUUID())).status,404);
   const ownFinding=await store.create(a.id,{...draft,kind:'finding'});
   assert((await reads.suggestions(a.id,ownFinding,'current',1)).items.some(i=>i.related?.id===loss));
  });
  await t.test('proyección mínima, lectura sin motor ni bloqueo global, validación y cuota compartida',async()=>{
   const before=await snapshot(),payload=JSON.stringify(await json(url));
   for(const secret of ['private','storageKey','storage_key','google','author_id','public_revision',String(draft.position.longitude),String(draft.position.latitude)])assert(!payload.includes(secret));
   const lock=await pool.connect();try{await lock.query('BEGIN');await lock.query('SELECT pg_advisory_xact_lock(25831,7)');await lock.query("SET LOCAL statement_timeout='2s'");await json(url);await json('/api/notifications');}finally{await lock.query('ROLLBACK');lock.release();}
   assert.equal(await snapshot(),before);
   for(const query of ['page=0','page=10001','page=2&page=1','view=bad','author='+a.id])assert.equal((await get(url+'?'+query)).status,400);
   const http=suggestionHttp(pool,auth,createNoticeLimits({RASTRO_PREVIEW_LIMIT:'2'}));
   const req=(path:string)=>new Request(base+path,{headers:{cookie:a.cookie}});
   assert.equal((await http.read(req(url),'suggestions',loss)).status,200);
   assert.equal((await http.read(req('/api/notifications'),'notifications')).status,200);
   const limited=await http.read(req(url+'/'+relation),'suggestion',loss,relation);assert.equal(limited.status,429);assert(limited.headers.get('retry-after'));
  });
  const n=(await json('/api/notifications') as NotificationResults).items.find(n=>n.suggestion.id===relation)!;
  await t.test('ocultación/restauración y notificación antigua: sin copias, imagen ni enlace ocultos',async()=>{
   await setNoticeVisibility(pool,finding,'hidden');
   const detail=await json(url+'/'+relation),notification=await json('/api/notifications/'+n.id);
   assert.deepEqual(detail.suggestion,{id:relation,status:'unavailable',messages:['Esta relación no está disponible porque uno de los avisos está oculto.']});
   assert.deepEqual(notification.suggestion,detail.suggestion);
   assert(!JSON.stringify(notification).includes(finding));assert(!JSON.stringify(notification).includes(draft.description));
   assert.equal((await get('/api/cases/'+finding+'/image')).status,404);
   assert(!(await json(url)).items.some((i:{id:string})=>i.id===relation));
   assert((await json(url+'?view=history')).items.some((i:{id:string})=>i.id===relation));
   await setNoticeVisibility(pool,finding,'visible');assert.equal((await json(url+'/'+relation)).suggestion.status,'current');
   assert.equal((await json('/api/notifications') as NotificationResults).items.filter(i=>i.id===n.id).length,1);
  });
  await t.test('revisiones actuales, invalidación, cierre e historial conservado',async()=>{
   const own=await store.readOwn(b.id,finding);
   await store.replace(b.id,finding,own.revisions,{...draft,species:'Gato'});
   assert.equal((await json(url+'/'+relation)).suggestion.status,'invalid');
   assert((await json(url+'/'+relation)).suggestion.messages.some((m:string)=>m.includes('especies')));
   // Simular una revisión no evaluada para demostrar defensa al leer sin reevaluación.
   await pool.query('UPDATE notice SET public_revision=public_revision+1 WHERE id=$1',[sighting]);
   assert.equal((await json(url+'/'+seen)).suggestion.status,'changed');
   const current=await store.readOwn(a.id,loss);await store.close(a.id,loss,current.revisions);
   assert.equal((await json(url)).items.length,0);assert((await json(url+'?view=history')).items.length>=2);
   assert.equal((await json('/api/notifications/'+n.id)).suggestion.status,'invalid');
  });
  const paged=await store.create(a.id,{...draft,species:'Paginación',kind:'loss'});
  const candidates:string[]=[];
  await t.test('orden SQL por distancia, publicación e ID; límite y páginas estables',async()=>{
   for(let i=0;i<28;i++)candidates.push(await store.create(b.id,{...draft,species:'Paginación',kind:'finding',description:'Candidato '+i}));
   await pool.query("UPDATE notice SET published_at='2026-12-01T00:00:00Z' WHERE id=ANY($1::uuid[])",[candidates]);
   const first=await reads.suggestions(a.id,paged,'current',1),second=await reads.suggestions(a.id,paged,'current',2);
   assert.equal(first.items.length,25);assert(first.hasMore);assert.equal(second.items.length,3);assert(!second.hasMore);
   assert.deepEqual([...first.items,...second.items].map(i=>i.related!.id),[...candidates].sort());
   assert.deepEqual(await reads.suggestions(a.id,paged,'current',1),first);
   await pool.query("UPDATE notice SET published_at='2026-12-02T00:00:00Z' WHERE id=$1",[candidates[0]]);
   assert.equal((await reads.suggestions(a.id,paged,'current',1)).items[0].related!.id,candidates[0]);
   const moved=await store.readOwn(b.id,candidates[0]);
   await store.replace(b.id,candidates[0],moved.revisions,{...draft,species:'Paginación',position:{longitude:2.20,latitude:41.38}});
   const ordered=await reads.suggestions(a.id,paged,'current',2);assert.equal(ordered.items.at(-1)!.related!.id,candidates[0]);assert(ordered.items.at(-1)!.distanceMetres!>0);
  });
  await t.test('HTML/RSC sin datos privados; móvil/escritorio, errores, respuestas tardías y recorrido',async()=>{
   const browser=await chromium.launch({headless:true}),browserBase=base.replace('127.0.0.1','localhost');await mkdir('test-results/ras007-query',{recursive:true});
   try{for(const viewport of [{width:360,height:800},{width:1280,height:720}]){
    const context=await browser.newContext({viewport,locale:'es-ES'});
    await context.addCookies([{name:ctx.authCookies.sessionToken.name,value:a.value,url:browserBase}]);
    const page=await context.newPage();const errors:string[]=[];page.on('pageerror',e=>errors.push(e.message));
    await page.goto(browserBase+'/notificaciones/'+n.id);await page.getByRole('link',{name:'Abrir sugerencia en mi caso'}).click();await page.waitForURL('**/sugerencias/'+relation);await page.getByRole('heading',{name:'Relación invalidada'}).waitFor();
    const photo=page.getByRole('img',{name:/Fotografía del animal/});await photo.waitFor();assert(await photo.evaluate((img:HTMLImageElement)=>img.complete&&img.naturalWidth===40));
    await page.screenshot({path:`test-results/ras007-query/${viewport.width}-relation-photo.png`,fullPage:true});
    await setNoticeVisibility(pool,finding,'hidden');await page.reload();await page.getByRole('heading',{name:'Relación no disponible'}).waitFor();assert.equal(await page.locator('.suggestion-relation img, .suggestion-relation a').count(),0);assert(!await page.locator('main').innerText().then(s=>s.includes(draft.description)));
    await page.screenshot({path:`test-results/ras007-query/${viewport.width}-unavailable.png`,fullPage:true});
    await setNoticeVisibility(pool,finding,'visible');await page.reload();await page.getByRole('link',{name:'Consultar ficha pública'}).click();await page.waitForURL('**/avisos/'+finding);await page.getByRole('heading',{name:/Gato/}).first().waitFor();
    await page.goto(browserBase+'/avisos/'+paged+'/sugerencias');await page.locator('.suggestion-relation').first().waitFor();
    assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));await page.screenshot({path:`test-results/ras007-query/${viewport.width}-suggestions.png`,fullPage:true});
    await page.getByRole('button',{name:'Siguiente',exact:true}).click();await page.getByText('Página 2',{exact:true}).waitFor();
    await page.route('**/api/cases/*/suggestions?*',route=>route.fulfill({status:503,json:{error:'Fallo sintético de consulta'}}));
    await page.getByRole('button',{name:'Historial',exact:true}).click();await page.getByText('Fallo sintético de consulta',{exact:true}).waitFor();assert.equal(await page.locator('.suggestion-relation').count(),0);
    await page.screenshot({path:`test-results/ras007-query/${viewport.width}-error.png`,fullPage:true});
    await page.unroute('**/api/cases/*/suggestions?*');await page.getByRole('button',{name:'Reintentar'}).click();await page.getByText('No hay relaciones en el historial.',{exact:true}).waitFor();
    // Respuesta antigua incluso si el transporte ignora AbortSignal.
    const old=await reads.suggestions(a.id,paged,'current',1);old.items[0].related!.description='RESPUESTA ANTIGUA';
    await page.evaluate(payload=>{const original=window.fetch;const w=window as typeof window&{releaseOld?:()=>void};window.fetch=(input,init)=>String(input).includes('view=current')?new Promise<Response>(resolve=>{w.releaseOld=()=>resolve(new Response(JSON.stringify(payload),{headers:{'content-type':'application/json'}}));}):original(input,init);},old);
    await page.getByRole('button',{name:'Vigentes',exact:true}).click();await page.getByRole('status').waitFor();assert.equal(await page.locator('.suggestion-relation').count(),0);
    await page.getByRole('button',{name:'Historial',exact:true}).click();await page.getByText('No hay relaciones en el historial.',{exact:true}).waitFor();await page.evaluate(()=>(window as typeof window&{releaseOld?:()=>void}).releaseOld?.());assert.equal(await page.getByText('RESPUESTA ANTIGUA',{exact:true}).count(),0);
    await page.screenshot({path:`test-results/ras007-query/${viewport.width}-history-empty.png`,fullPage:true});assert.deepEqual(errors,[]);await context.close();
   }
   for(const headers of [{},{RSC:'1'}] as Record<string,string>[]){
    const response=await get('/avisos/'+loss+'/sugerencias',b.cookie,headers);const body=await response.text();assert(!body.includes(draft.description));assert(!body.includes(finding));assert(!response.headers.get('cache-control')?.includes('s-maxage'));
   }
   }finally{await browser.close();}
  });
 }finally{await pool.end();}
});
