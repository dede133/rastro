import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdir } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { chromium } from 'playwright-core';
import { makeSignature } from 'better-auth/crypto';
import { createAuth } from '../src/server/auth/auth.ts';
import { authAccess,AccessError } from '../src/server/auth/access.ts';
import { caseStore } from '../src/server/model/cases.ts';
import { migrate } from '../src/server/model/migrate.ts';
import { setNoticeVisibility } from '../src/server/model/suggestions.ts';
import { suggestionReadStore } from '../src/server/model/suggestion-reads.ts';
import { suggestionRatingStore,RatingConflictError,type RatingInput } from '../src/server/model/suggestion-ratings.ts';
import { suggestionHttp } from '../src/server/notices/suggestion-http.ts';
import { createNoticeLimits } from '../src/server/notices/limits.ts';
import type { SuggestionDetail } from '../src/shared/suggestions.ts';

if(!/^rastro-ras004-test-[a-f0-9]{12}$/.test(process.env.RAS002_TEST_PROJECT??'')||process.env.PGHOST!=='127.0.0.1'||process.env.PGDATABASE!=='rastro_ras002_test')throw new Error('Base aislada obligatoria.');
const base=process.env.RAS003_HTTP_URL!;
if(!/^http:\/\/127\.0\.0\.1:\d+$/.test(base))throw new Error('Servidor aislado obligatorio.');
const pool=new Pool({password:process.env.POSTGRES_PASSWORD,max:12}),store=caseStore(pool),reads=suggestionReadStore(pool),ratings=suggestionRatingStore(pool);
const auth=createAuth(pool,{BETTER_AUTH_SECRET:process.env.RAS003_TEST_SECRET});
const draft={species:'Perro',description:'Animal sintético RF13',position:{longitude:2.180012345,latitude:41.380012345},event:{kind:'unknown' as const}};
async function until(predicate:()=>Promise<boolean>){const end=Date.now()+7000;while(Date.now()<end){if(await predicate())return;await delay(15);}assert.fail('No se alcanzó la barrera SQL real.');}
async function waiters(count:number,objid=7){await until(async()=>Number((await pool.query("SELECT count(*) n FROM pg_locks WHERE locktype='advisory' AND classid=25831 AND objid=$1 AND NOT granted",[objid])).rows[0].n)===count);}
async function blocker(objid=7){const c=await pool.connect();await c.query('BEGIN');await c.query('SELECT pg_advisory_xact_lock(25831,$1)',[objid]);return async()=>{await c.query('COMMIT');c.release();};}
const rows=async()=>JSON.stringify((await pool.query('SELECT * FROM suggestion_rating ORDER BY suggestion_id,case_id,author_id')).rows);
async function domain(){const data=[];for(const table of ['notice','animal_case','sighting','private_location','notice_photo','suggestion','suggestion_evaluation','suggestion_notification'])data.push((await pool.query(`SELECT jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)::text) data FROM ${table} t`)).rows[0].data);return JSON.stringify(data);}

test('RAS-007 RF13/CU07: valoraciones privadas, transacciones y navegador', {timeout:220000},async t=>{
 try{
  await migrate(pool);await migrate(pool);assert.equal((await pool.query('SELECT count(*)::int n FROM suggestion_rating')).rows[0].n,0);
  const ctx=await auth.$context;
  async function actor(label:string){
   const user=await ctx.internalAdapter.createUser({name:label,email:label+'@example.test',emailVerified:true},{method:'oauth',oauth:{providerId:'google'}});
   await ctx.internalAdapter.createAccount({userId:user.id,providerId:'google',accountId:'synthetic-'+label});
   const session=await ctx.internalAdapter.createSession(user.id,false);assert(session);
   const value=encodeURIComponent(session.token+'.'+await makeSignature(session.token,process.env.RAS003_TEST_SECRET!));
   const cookie=ctx.authCookies.sessionToken.name+'='+value;
   const resolved=await authAccess(pool,auth).resolve(new Headers({cookie}));assert(resolved.state==='active');return {id:resolved.account.id,cookie,value};
  }
  const a=await actor('rf13-a'),b=await actor('rf13-b'),admin=await actor('rf13-admin'),suspended=await actor('rf13-suspended');
  await pool.query("UPDATE local_account SET role='admin' WHERE id=$1",[admin.id]);await pool.query("UPDATE local_account SET state='suspended' WHERE id=$1",[suspended.id]);
  type Actor=typeof a;
  let group=0;
  async function fixture(candidate:Actor=b,kind:'finding'|'sighting'='finding'){
   const input={...draft,species:'Especie sintética '+group++};
   const loss=await store.create(a.id,{...input,kind:'loss'});
   const other=kind==='finding'?await store.create(candidate.id,{...input,kind}):await store.createSighting(candidate.id,{...input,kind});
   const id=(await pool.query('SELECT id FROM suggestion WHERE loss_id=$1 AND candidate_id=$2',[loss,other])).rows[0].id as string;
   const path=(caseId=loss)=>`/api/cases/${caseId}/suggestions/${id}`;
   return {loss,other,id,input,path};
  }
  type Fixture=Awaited<ReturnType<typeof fixture>>;
  const body=async(f:Fixture,actor=a,caseId=f.loss,value:'relevant'|'dismissed'='relevant'):Promise<RatingInput>=>({value,evaluation:(await reads.suggestion(actor.id,caseId,f.id)).suggestion.evaluation!});
  const patch=(path:string,data:unknown,cookie=a.cookie,origin='http://localhost:3000')=>fetch(base+path,{method:'PATCH',headers:{cookie,origin,'content-type':'application/json'},body:JSON.stringify(data)});
  const read=async(f:Fixture,actor=a,caseId=f.loss):Promise<SuggestionDetail>=>{const r=await fetch(base+f.path(caseId),{headers:{cookie:actor.cookie}});assert.equal(r.status,200,await r.clone().text());assert.equal(r.headers.get('cache-control'),'no-store');return r.json();};
  const f=await fixture(),seen=await fixture(b,'sighting');
  await t.test('permisos por autor/tipo/destinatario, administrador, anónimo y suspendido; origen/cuerpo/cuota',async()=>{
   const input=await body(f);
   for(const [cookie,status] of [[b.cookie,404],[admin.cookie,404],['',401],[suspended.cookie,403]] as const)assert.equal((await patch(f.path(),input,cookie)).status,status);
   assert.equal((await patch(seen.path(seen.other),await body(seen),b.cookie)).status,404);
   assert.equal((await patch(f.path(randomUUID()),input)).status,404);
   assert.equal((await patch(`/api/cases/${seen.loss}/suggestions/${f.id}`,input)).status,404);
   assert.equal((await patch(f.path(),input,a.cookie,'https://example.test')).status,403);
   for(const bad of [{value:'confirmed',evaluation:input.evaluation},{...input,author:a.id},{value:'relevant'}, {...input,evaluation:{...input.evaluation,privateRevision:1}}, {...input,evaluation:{...input.evaluation,lossRevision:0}}, {...input,evaluation:{...input.evaluation,rulesVersion:'1'}}])assert.equal((await patch(f.path(),bad)).status,400);
   assert.equal((await patch(f.path()+'?case='+f.other,input)).status,400);
   const huge=await fetch(base+f.path(),{method:'PATCH',headers:{cookie:a.cookie,origin:'http://localhost:3000','content-type':'application/json'},body:' '.repeat(24577)});assert.equal(huge.status,400);
   const http=suggestionHttp(pool,auth,createNoticeLimits({RASTRO_PUBLISH_LIMIT:'1'}));
   const req=()=>new Request(base+f.path(),{method:'PATCH',headers:{cookie:a.cookie,origin:'http://localhost:3000','content-type':'application/json'},body:JSON.stringify(input)});
   assert.equal((await http.rate(req(),f.loss,f.id)).status,200);
   const second=await http.rate(req(),seen.loss,seen.id);assert.equal(second.status,429);assert(second.headers.get('retry-after'));
   await assert.rejects(pool.query(`INSERT INTO suggestion_rating SELECT suggestion_id,$1,$2,value,rules_version,loss_revision,candidate_revision,updated_at FROM suggestion_rating LIMIT 1`,[seen.other,b.id]),{code:'23514'});
   await assert.rejects(pool.query('UPDATE suggestion_rating SET candidate_revision=2147483647 WHERE suggestion_id=$1',[f.id]),{code:'23503'});
  });
  await t.test('guardado, cambio explícito e idempotencia; independencia por autor y por caso de autor común',async()=>{
   const before=await domain(),input=await body(f);
   const r=await patch(f.path(),input);assert.equal(r.status,200);assert.equal(r.headers.get('cache-control'),'no-store');assert(r.headers.get('vary')?.includes('Cookie'));
   const one=await rows();assert.equal((await patch(f.path(),input)).status,200);assert.equal(await rows(),one);
   await Promise.all([ratings.save(a.id,f.loss,f.id,input),ratings.save(a.id,f.loss,f.id,input)]);assert.equal(await rows(),one);
   assert.equal((await read(f,b,f.other)).suggestion.rating,undefined);
   assert.equal((await patch(f.path(f.other),await body(f,b,f.other,'dismissed'),b.cookie)).status,200);
   assert.equal((await read(f)).suggestion.rating!.value,'relevant');assert.equal((await read(f,b,f.other)).suggestion.rating!.value,'dismissed');
   assert.equal((await patch(f.path(),{...input,value:'dismissed'})).status,200);assert.equal((await read(f)).suggestion.rating!.value,'dismissed');
   assert.equal(await domain(),before);
   const common=await fixture(a),lossInput=await body(common),findingInput=await body(common,a,common.other,'dismissed');
   await ratings.save(a.id,common.loss,common.id,lossInput);await ratings.save(a.id,common.other,common.id,findingInput);
   assert.equal((await read(common)).suggestion.rating!.value,'relevant');assert.equal((await read(common,a,common.other)).suggestion.rating!.value,'dismissed');
   assert.equal((await pool.query('SELECT count(*)::int n FROM suggestion_rating WHERE suggestion_id=$1',[common.id])).rows[0].n,2);
   assert.equal((await patch(seen.path(),await body(seen))).status,200);
  });
  await t.test('corrección compatible y 409 conserva juicio anterior hasta acción expresa; intracelda no lo envejece',async()=>{
   const previous=await body(f),own=await store.readOwn(b.id,f.other);
   await store.replace(b.id,f.other,own.revisions,{...f.input,description:'Datos compatibles corregidos'});
   const earlier=await rows();assert.equal((await read(f)).suggestion.rating!.status,'previous');assert.equal((await read(f,b,f.other)).suggestion.rating!.status,'previous');
   assert.equal((await patch(f.path(),previous)).status,409);assert.equal(await rows(),earlier);
   assert.equal((await patch(f.path(),await body(f,a,f.loss,'dismissed'))).status,200);assert.equal((await read(f)).suggestion.rating!.status,'current');assert.equal((await read(f,b,f.other)).suggestion.rating!.status,'previous');
   const current=await store.readOwn(b.id,f.other),point=(await pool.query('SELECT ST_AsGeoJSON(ST_Transform(ST_SetSRID(ST_MakePoint((cell_x+0.7)*500,(cell_y+0.6)*500),25831),4326))::json p FROM notice WHERE id=$1',[f.other])).rows[0].p.coordinates;
   const token=(await read(f)).suggestion.evaluation;
   await store.replace(b.id,f.other,current.revisions,{...f.input,description:current.description,position:{longitude:point[0],latitude:point[1]}});
   assert.deepEqual((await read(f)).suggestion.evaluation,token);assert.equal((await read(f)).suggestion.rating!.status,'current');
  });
  await t.test('incompatibilidad, cierre, ocultación/restauración; antecedentes sin contenido oculto',async()=>{
   const x=await fixture(),input=await body(x);await ratings.save(a.id,x.loss,x.id,input);
   await setNoticeVisibility(pool,x.other,'hidden');const hidden=await read(x);assert.deepEqual(Object.keys(hidden.suggestion).sort(),['id','messages','status']);assert(!JSON.stringify(hidden).includes(x.other));
   const snapshot=await rows();assert.equal((await patch(x.path(),input)).status,409);assert.equal(await rows(),snapshot);
   await setNoticeVisibility(pool,x.other,'visible');assert.equal((await read(x)).suggestion.rating!.status,'previous');assert.equal((await patch(x.path(),input)).status,409);
   await ratings.save(a.id,x.loss,x.id,await body(x));
   const own=await store.readOwn(b.id,x.other);await store.replace(b.id,x.other,own.revisions,{...x.input,species:'Otra especie'});
   assert.equal((await read(x)).suggestion.rating!.status,'antecedent');assert.equal((await patch(x.path(),await body(f))).status,409);
   const y=await fixture();await ratings.save(a.id,y.loss,y.id,await body(y));const loss=await store.readOwn(a.id,y.loss);await store.close(a.id,y.loss,loss.revisions);
   assert.equal((await read(y)).suggestion.rating!.status,'antecedent');assert.equal((await patch(y.path(),input)).status,409);
   const archived=await reads.suggestions(a.id,y.loss,'history',1);assert.equal(archived.items[0].rating!.status,'antecedent');
  });
  await t.test('concurrencia real: edición/cierre/ocultación antes de valorar; valoración antes de edición',async()=>{
   for(const action of ['edit','close','hide'] as const){
    const x=await fixture(),input=await body(x),own=await store.readOwn(b.id,x.other),release=await blocker();
    const mutation=action==='edit'?store.replace(b.id,x.other,own.revisions,{...x.input,description:'Corrección concurrente'}):action==='close'?store.close(b.id,x.other,own.revisions):setNoticeVisibility(pool,x.other,'hidden');
    await waiters(1);const save=assert.rejects(ratings.save(a.id,x.loss,x.id,input),RatingConflictError);
    try{await waiters(2);}finally{await release();}await mutation;await save;
    assert.equal((await pool.query('SELECT count(*)::int n FROM suggestion_rating WHERE suggestion_id=$1',[x.id])).rows[0].n,0);
   }
   const x=await fixture(),input=await body(x),own=await store.readOwn(b.id,x.other),release=await blocker();
   const save=ratings.save(a.id,x.loss,x.id,input);await waiters(1);
   const edit=store.replace(b.id,x.other,own.revisions,{...x.input,description:'Edición posterior al juicio'});
   try{await waiters(2);}finally{await release();}await save;await edit;assert.equal((await read(x)).suggestion.rating!.status,'previous');
  });
  await t.test('rollback, cancelación tras esperas y cuenta revalidada dentro de la transacción',async()=>{
   const x=await fixture(),input=await body(x);
   await pool.query(`CREATE FUNCTION synthetic_rating_failure() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'synthetic rollback'; END $$;
     CREATE TRIGGER synthetic_rating_failure BEFORE INSERT OR UPDATE ON suggestion_rating FOR EACH ROW EXECUTE FUNCTION synthetic_rating_failure()`);
   const before=await rows(),unchanged=await domain();
   try{assert.equal((await patch(x.path(),input)).status,503);assert.equal((await patch(f.path(),await body(f))).status,503);assert.equal(await rows(),before);assert.equal(await domain(),unchanged);}finally{await pool.query('DROP TRIGGER synthetic_rating_failure ON suggestion_rating; DROP FUNCTION synthetic_rating_failure()');}
   const release=await blocker(),controller=new AbortController();const cancelled=assert.rejects(ratings.save(a.id,x.loss,x.id,input,controller.signal),{name:'AbortError'});
   try{await waiters(1);controller.abort();}finally{await release();}await cancelled;assert.equal(await rows(),before);
   const account=await pool.connect();await account.query('BEGIN');await account.query('SELECT id FROM local_account WHERE id=$1 FOR UPDATE',[a.id]);
   const afterAccount=new AbortController(),pending=assert.rejects(ratings.save(a.id,x.loss,x.id,input,afterAccount.signal),{name:'AbortError'});
   try{await until(async()=>Number((await pool.query("SELECT count(*) n FROM pg_stat_activity WHERE wait_event_type='Lock' AND query LIKE 'SELECT state FROM local_account%'")).rows[0].n)>0);afterAccount.abort();}finally{await account.query('ROLLBACK');account.release();}await pending;assert.equal(await rows(),before);
   const release2=await blocker(),denied=assert.rejects(ratings.save(a.id,x.loss,x.id,input),AccessError);
   try{await waiters(1);await pool.query("UPDATE local_account SET state='suspended' WHERE id=$1",[a.id]);}finally{await release2();}
   await denied;await pool.query("UPDATE local_account SET state='active' WHERE id=$1",[a.id]);assert.equal(await rows(),before);
   // Una primera escritura ya iniciada conserva la política de confirmación.
   await pool.query(`CREATE FUNCTION synthetic_rating_wait() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN PERFORM pg_advisory_xact_lock(25831,8); RETURN NEW; END $$;
     CREATE TRIGGER synthetic_rating_wait BEFORE INSERT ON suggestion_rating FOR EACH ROW EXECUTE FUNCTION synthetic_rating_wait()`);
   const releaseWrite=await blocker(8),late=new AbortController();const committed=ratings.save(a.id,x.loss,x.id,input,late.signal);
   try{await waiters(1,8);late.abort();}finally{await releaseWrite();}
   try{assert.equal((await committed).rating.value,'relevant');assert.equal((await read(x)).suggestion.rating!.value,'relevant');}finally{await pool.query('DROP TRIGGER synthetic_rating_wait ON suggestion_rating; DROP FUNCTION synthetic_rating_wait()');}
  });
  await t.test('navegador móvil/escritorio: notificación, guardar/cambiar, 409 explícito, error y respuestas tardías',async()=>{
   const browser=await chromium.launch({headless:true}),browserBase=base.replace('127.0.0.1','localhost');await mkdir('test-results/ras007-ratings',{recursive:true});
   try{for(const viewport of [{width:360,height:800},{width:1280,height:720}]){
    const x=await fixture(),context=await browser.newContext({viewport,locale:'es-ES'}),page=await context.newPage(),errors:string[]=[];page.on('pageerror',e=>errors.push(e.message));
    try{
     await context.addCookies([{name:ctx.authCookies.sessionToken.name,value:a.value,url:browserBase}]);
     // El servidor aislado expone un puerto efímero; conservar el control de
     // origen canónico del proyecto igual que en los otros tests de escritura.
     await context.route('**/api/**',async route=>{if(route.request().method()==='PATCH'){const response=await route.fetch({headers:{...route.request().headers(),origin:'http://localhost:3000'}});return route.fulfill({response});}return route.continue();});
     const n=(await pool.query('SELECT id FROM suggestion_notification WHERE suggestion_id=$1 AND recipient_id=$2',[x.id,a.id])).rows[0].id;
     await page.goto(browserBase+'/notificaciones/'+n);await page.getByRole('link',{name:'Abrir sugerencia en mi caso'}).click();await page.waitForURL('**/sugerencias/'+x.id);
     await page.getByText('Todavía no has valorado esta sugerencia.',{exact:true}).waitFor();await page.getByRole('button',{name:'Marcar como relevante',exact:true}).click();await page.getByText('Valoración guardada.',{exact:true}).waitFor();assert.equal((await read(x)).suggestion.rating!.value,'relevant');
     await page.getByRole('button',{name:'Marcar como descartada',exact:true}).click();await page.getByText('Tu valoración: Descartada.',{exact:true}).waitFor();await page.reload();await page.getByText('Tu valoración: Descartada.',{exact:true}).waitFor();
     const own=await store.readOwn(b.id,x.other);await store.replace(b.id,x.other,own.revisions,{...x.input,description:'Corrección compatible para revisar'});
     await page.getByRole('button',{name:'Marcar como relevante',exact:true}).click();await page.getByText('La sugerencia ha cambiado o ya no está vigente. Consulta la información actual antes de volver a valorar.',{exact:true}).waitFor();assert.equal((await read(x)).suggestion.rating!.value,'dismissed');
     assert.equal(await page.locator('.suggestion-relation').count(),0);assert.equal(await page.getByRole('button',{name:'Marcar como relevante',exact:true}).count(),0);await page.screenshot({path:`test-results/ras007-ratings/${viewport.width}-conflict.png`,fullPage:true});
     await page.getByRole('button',{name:'Consultar información actual',exact:true}).click();await page.getByText('Tu valoración corresponde a una revisión anterior.',{exact:false}).waitFor();await page.screenshot({path:`test-results/ras007-ratings/${viewport.width}-previous.png`,fullPage:true});
     await page.route('**/api/cases/*/suggestions/*',route=>route.request().method()==='PATCH'?route.fulfill({status:503,json:{error:'Fallo sintético al guardar'}}):route.continue());
     await page.getByRole('button',{name:'Marcar como relevante',exact:true}).click();await page.getByText('Fallo sintético al guardar',{exact:true}).waitFor();assert.equal(await page.getByText('Valoración guardada.',{exact:true}).count(),0);await page.screenshot({path:`test-results/ras007-ratings/${viewport.width}-error.png`,fullPage:true});
     await page.unroute('**/api/cases/*/suggestions/*');await page.getByRole('button',{name:'Reintentar valoración',exact:true}).click();await page.getByText('Valoración guardada.',{exact:true}).waitFor();assert.equal((await read(x)).suggestion.rating!.status,'current');
     assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));await page.screenshot({path:`test-results/ras007-ratings/${viewport.width}-saved.png`,fullPage:true});
     await setNoticeVisibility(pool,x.other,'hidden');await page.getByRole('button',{name:'Marcar como descartada',exact:true}).click();await page.getByRole('button',{name:'Consultar información actual',exact:true}).waitFor();assert.equal(await page.locator('.suggestion-relation').count(),0);
     await page.getByRole('button',{name:'Consultar información actual',exact:true}).click();await page.getByRole('heading',{name:'Relación no disponible',exact:true}).waitFor();assert.equal(await page.locator('.own-rating').count(),0);assert.equal(await page.getByRole('link',{name:'Consultar ficha pública',exact:true}).count(),0);await page.screenshot({path:`test-results/ras007-ratings/${viewport.width}-hidden.png`,fullPage:true});
     await setNoticeVisibility(pool,x.other,'visible');await page.reload();await page.getByText('Tu valoración corresponde a una revisión anterior.',{exact:false}).waitFor();await page.getByRole('button',{name:'Marcar como relevante',exact:true}).click();await page.getByText('Valoración guardada.',{exact:true}).waitFor();
     // Un transporte que ignora cancelación no puede actualizar la otra relación.
     const otherCandidate=await store.create(b.id,{...x.input,description:'Otra relación sintética',kind:'finding'});
     const otherId=(await pool.query('SELECT id FROM suggestion WHERE loss_id=$1 AND candidate_id=$2',[x.loss,otherCandidate])).rows[0].id as string;
     await page.evaluate(()=>{const original=window.fetch;const w=window as typeof window&{releaseRating?:()=>void;ratingRequests?:number};w.ratingRequests=0;window.fetch=(input,init)=>init?.method==='PATCH'?new Promise<Response>(resolve=>{w.ratingRequests!++;w.releaseRating=()=>resolve(new Response(JSON.stringify({rating:{value:'dismissed',status:'current'}}),{headers:{'content-type':'application/json'}}));}):original(input,init);});
     await page.getByRole('button',{name:'Marcar como descartada',exact:true}).click();await page.getByText('Guardando valoración…',{exact:true}).waitFor();assert(await page.getByRole('button',{name:'Marcar como relevante',exact:true}).isDisabled());assert.equal(await page.evaluate(()=>(window as typeof window&{ratingRequests:number}).ratingRequests),1);
     // Recorrido cliente real, sin recargar ni reemplazar window.fetch.
     await page.getByRole('link',{name:'Volver a mi caso',exact:true}).click();await page.waitForURL('**/avisos/'+x.loss);
     await page.getByRole('link',{name:'Consultar sugerencias de mi caso',exact:true}).click();await page.waitForURL('**/sugerencias');
     await page.locator('.loss-list > li').filter({hasText:'Otra relación sintética'}).getByRole('link',{name:'Abrir relación',exact:true}).click();await page.waitForURL('**/sugerencias/'+otherId);
     await page.getByText('Todavía no has valorado esta sugerencia.',{exact:true}).waitFor();await page.evaluate(()=>(window as typeof window&{releaseRating?:()=>void}).releaseRating?.());assert.equal(await page.getByText('Tu valoración: Descartada.',{exact:true}).count(),0);assert.equal(await page.getByText('Valoración guardada.',{exact:true}).count(),0);
     assert.deepEqual(errors,[]);
    }finally{await context.close();}
   }}finally{await browser.close();}
  });
 }finally{await pool.end();}
});
