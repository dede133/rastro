import { exercisePhotoEditor } from './helpers/edit-photo.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { Pool } from 'pg';
import sharp from 'sharp';
import { chromium } from 'playwright-core';
import { makeSignature } from 'better-auth/crypto';
import { createAuth } from '../src/server/auth/auth.ts';
import { authAccess } from '../src/server/auth/access.ts';
import { caseStore } from '../src/server/model/cases.ts';
import { migrate } from '../src/server/model/migrate.ts';
import { noticeHttp } from '../src/server/notices/http.ts';
import { createNoticeLimits } from '../src/server/notices/limits.ts';
import type { OwnSighting } from '../src/shared/own-case.ts';

if(!/^rastro-ras004-test-[a-f0-9]{12}$/.test(process.env.RAS002_TEST_PROJECT??'')||process.env.PGHOST!=='127.0.0.1'||process.env.PGDATABASE!=='rastro_ras002_test')throw new Error('Base aislada obligatoria.');
const base=process.env.RAS003_HTTP_URL!;
if(!/^http:\/\/127\.0\.0\.1:\d+$/.test(base))throw new Error('Servidor aislado obligatorio.');
const pool=new Pool({password:process.env.POSTGRES_PASSWORD}),cases=caseStore(pool),sightings=caseStore(pool,undefined,'sighting');
const auth=createAuth(pool,{BETTER_AUTH_SECRET:process.env.RAS003_TEST_SECRET});
const draft={species:'Perro',description:'Avistamiento sintético RF07',position:{longitude:2.180012345,latitude:41.380012345},event:{kind:'exact' as const,at:{local:'2026-11-20T12:15:00.000'},zone:'Europe/Madrid'}};
async function request(url:string,method='GET',body?:unknown,cookie='') {
  return fetch(base+url,{method,headers:{cookie,origin:'http://localhost:3000','content-type':'application/json'},...(body===undefined?{}:{body:JSON.stringify(body)})});
}
const snapshot=async(id:string)=>(await pool.query('SELECT to_jsonb(n) n,to_jsonb(p) p,to_jsonb(s) s,to_jsonb(f) f FROM notice n JOIN private_location p ON p.notice_id=n.id JOIN sighting s ON s.notice_id=n.id LEFT JOIN notice_photo f ON f.notice_id=n.id WHERE n.id=$1',[id])).rows[0];
const parentSnapshot=async(id:string)=>(await pool.query('SELECT to_jsonb(n) n,to_jsonb(c) c FROM notice n JOIN animal_case c ON c.notice_id=n.id WHERE n.id=$1',[id])).rows[0];
const count=async()=>Number((await pool.query('SELECT count(*) FROM notice')).rows[0].count);

test('RF07/CU04: edición propia, revisiones, invariancia privada y relaciones conservadas',async t=>{
  try{
    await migrate(pool);const ctx=await auth.$context;
    async function fixture(label:string){
      const user=await ctx.internalAdapter.createUser({name:label,email:label+'@example.test',emailVerified:true},{method:'oauth',oauth:{providerId:'google'}});
      await ctx.internalAdapter.createAccount({userId:user.id,providerId:'google',accountId:'synthetic-'+label});
      const session=await ctx.internalAdapter.createSession(user.id,false);assert(session);
      const value=encodeURIComponent(session.token+'.'+await makeSignature(session.token,process.env.RAS003_TEST_SECRET!)),cookie=ctx.authCookies.sessionToken.name+'='+value;
      const resolved=await authAccess(pool,auth).resolve(new Headers({cookie}));assert(resolved.state==='active');return {cookie,value,account:resolved.account};
    }
    const owner=await fixture('rf07-owner'),other=await fixture('rf07-other'),suspended=await fixture('rf07-suspended');
    await pool.query("UPDATE local_account SET role='admin' WHERE id=$1",[other.account.id]);
    await pool.query("UPDATE local_account SET state='suspended' WHERE id=$1",[suspended.account.id]);
    const own=async(id:string):Promise<OwnSighting>=>(await (await request('/api/sightings/'+id+'/own','GET',undefined,owner.cookie)).json());
    async function photoSighting(caseId?:string){
      const png=await sharp({create:{width:40,height:30,channels:3,background:'#315d47'}}).png().toBuffer(),form=new FormData();
      form.set('payload',JSON.stringify({...draft,kind:'sighting',...(caseId?{caseId}:{})}));form.set('photo',new Blob([png],{type:'image/png'}),'fixture.png');
      const response=await fetch(base+'/api/sightings',{method:'POST',headers:{cookie:owner.cookie,origin:'http://localhost:3000'},body:form});assert.equal(response.status,201,await response.clone().text());return (await response.json()).id as string;
    }
    await t.test('sesión/autoría, tipo, origen, validación e inmutables: ningún cambio parcial',async()=>{
      const id=await photoSighting(),url='/api/sightings/'+id,current=await own(id),before=await snapshot(id);
      for(const [cookie,status] of [['',401],[other.cookie,404]] as const){
        assert.equal((await request(url+'/own','GET',undefined,cookie)).status,status);
        assert.equal((await request(url,'PATCH',{input:draft,revisions:current.revisions},cookie)).status,status);
      }
      assert.equal((await request(url,'PATCH',{input:draft,revisions:current.revisions},suspended.cookie)).status,403);
      // Comprobar la suspensión revoca la sesión: las peticiones siguientes son anónimas.
      assert.equal((await request(url+'/own','GET',undefined,suspended.cookie)).status,401);
      await assert.rejects(sightings.replace(suspended.account.id,id,current.revisions,draft));
      const privateResponse=await request(url+'/own','GET',undefined,owner.cookie);assert.equal(privateResponse.headers.get('cache-control'),'no-store');assert(privateResponse.headers.get('vary')?.includes('Cookie'));assert.deepEqual(current.position,draft.position);assert.equal(current.kind,'sighting');assert(!('state' in current));
      const actions=await request(url+'/own?view=actions','GET',undefined,owner.cookie);assert.deepEqual(await actions.json(),{revisions:current.revisions});
      assert.equal((await request('/api/cases/'+id+'/own','GET',undefined,owner.cookie)).status,404);
      assert.equal((await request('/api/cases/'+id,'PATCH',{input:draft,revisions:current.revisions},owner.cookie)).status,404);
      assert.equal((await request('/api/cases/'+id+'/close','POST',{revisions:current.revisions},owner.cookie)).status,404);
      assert.equal((await request(url+'/close','POST',{revisions:current.revisions},owner.cookie)).status,404);
      const caseId=await cases.create(owner.account.id,{...draft,kind:'loss'});
      assert.equal((await request('/api/sightings/'+caseId+'/own','GET',undefined,owner.cookie)).status,404);
      assert.equal((await request('/api/sightings/'+caseId,'PATCH',{input:draft,revisions:current.revisions},owner.cookie)).status,404);
      assert.equal((await fetch(base+url,{method:'PATCH',headers:{cookie:owner.cookie,origin:'https://example.test','content-type':'application/json'},body:JSON.stringify({input:draft,revisions:current.revisions})})).status,403);
      for(const input of [{...draft,species:''},{...draft,event:{kind:'exact',at:{local:'2026-03-29T02:30'}}},...['photo','caseId','authorId','visibility','state','kind'].map(field=>({...draft,[field]:'forged'}))])
        assert.equal((await request(url,'PATCH',{input,revisions:current.revisions},owner.cookie)).status,400);
      assert.equal((await request(url,'PATCH',{input:draft,revisions:{publicRevision:0,privateRevision:1}},owner.cookie)).status,400);
      assert.deepEqual(await snapshot(id),before);
      for(const publicUrl of ['/api/cases/'+id,'/api/cases','/avisos/'+id,'/avistamientos/'+id+'/editar']){
        const body=await (await request(publicUrl)).text();for(const secret of [String(draft.position.longitude),String(draft.position.latitude),'privateRevision','storage_key'])assert(!body.includes(secret),publicUrl+' '+secret);
      }
    });
    for(const mode of ['independent','closed','hidden'] as const){
      await t.test(mode+': intracelda/cambio público, foto/vínculo/publicación/visibilidad y caso intactos',async()=>{
        const caseId=mode==='independent'?undefined:await cases.create(other.account.id,{...draft,kind:mode==='closed'?'loss':'finding'}),id=await photoSighting(caseId),url='/api/sightings/'+id;
        if(caseId){if(mode==='closed'){const parent=await cases.readOwn(other.account.id,caseId);await cases.close(other.account.id,caseId,parent.revisions);}else await pool.query("UPDATE notice SET visibility='hidden' WHERE id=$1",[caseId]);}
        const parentBefore=caseId?await parentSnapshot(caseId):null,before=await snapshot(id),publicBefore=await (await request('/api/cases/'+id)).json(),listBefore=await (await request('/api/cases')).json(),image=await (await request('/api/cases/'+id+'/image')).arrayBuffer();
        let current=await own(id);
        const coordinates=(await pool.query('SELECT ST_AsGeoJSON(ST_Transform(ST_SetSRID(ST_MakePoint((cell_x+0.99)*500,(cell_y+0.5)*500),25831),4326))::json p FROM notice WHERE id=$1',[id])).rows[0].p.coordinates;
        const moved={...draft,position:{longitude:coordinates[0],latitude:coordinates[1]}};
        assert.equal((await request(url,'PATCH',{input:moved,revisions:current.revisions},owner.cookie)).status,200);
        assert.deepEqual(await (await request('/api/cases/'+id)).json(),publicBefore);assert.deepEqual(await (await request('/api/cases')).json(),listBefore);
        assert.equal((await own(id)).revisions.privateRevision,current.revisions.privateRevision+1);
        const afterMove=await snapshot(id);assert.equal((await request(url,'PATCH',{input:draft,revisions:current.revisions},owner.cookie)).status,409);assert.deepEqual(await snapshot(id),afterMove);
        current=await own(id);
        const changed={...moved,description:'Corrección pública '+mode,position:{longitude:2.3,latitude:41.4},event:{kind:'approximate' as const,day:'2026-10-25',zone:'Europe/Madrid'}};
        assert.equal((await request(url,'PATCH',{input:changed,revisions:current.revisions},owner.cookie)).status,200);
        const after=await snapshot(id),publicAfter=await (await request('/api/cases/'+id)).json();assert.notDeepEqual(publicAfter.cell,publicBefore.cell);assert.equal(publicAfter.public_revision,publicBefore.public_revision+1);assert.notEqual(publicAfter.public_updated_at,publicBefore.public_updated_at);
        assert.equal(after.n.published_at,before.n.published_at);assert.equal(after.n.author_id,before.n.author_id);assert.equal(after.n.visibility,before.n.visibility);assert.deepEqual(after.s,before.s);assert.deepEqual(after.f,before.f);assert.deepEqual(await (await request('/api/cases/'+id+'/image')).arrayBuffer(),image);
        if(caseId){assert.deepEqual(await parentSnapshot(caseId),parentBefore);assert.equal(publicAfter.linked_case_id,mode==='hidden'?null:caseId);}
        await pool.query("UPDATE notice SET visibility='hidden' WHERE id=$1",[id]);current=await own(id);
        assert.equal((await request(url,'PATCH',{input:{...changed,description:'Corrección propia oculta'},revisions:current.revisions},owner.cookie)).status,200);assert.equal((await snapshot(id)).n.visibility,'hidden');assert.equal((await request('/api/cases/'+id)).status,404);assert.equal((await request('/api/cases/'+id+'/image')).status,404);
        if(caseId)assert.deepEqual(await parentSnapshot(caseId),parentBefore);
      });
    }
    await t.test('dos ediciones concurrentes, revisión pública obsoleta y rollback SQL de posición/datos',async()=>{
      const id=await photoSighting(),url='/api/sightings/'+id,current=await own(id);
      const results=await Promise.all(['A','B'].map(description=>request(url,'PATCH',{input:{...draft,description},revisions:current.revisions},owner.cookie)));assert.deepEqual(results.map(r=>r.status).sort(),[200,409]);
      const before=await snapshot(id);assert.equal((await request(url,'PATCH',{input:draft,revisions:current.revisions},owner.cookie)).status,409);assert.deepEqual(await snapshot(id),before);
      const latest=await own(id);await pool.query(`CREATE FUNCTION rf07_fail() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'synthetic'; END $$; CREATE TRIGGER rf07_fail BEFORE UPDATE ON notice FOR EACH ROW EXECUTE FUNCTION rf07_fail()`);
      try{assert.equal((await request(url,'PATCH',{input:{...draft,description:'No debe persistir',position:{longitude:2.4,latitude:41.5}},revisions:latest.revisions},owner.cookie)).status,503);assert.deepEqual(await snapshot(id),before);}finally{await pool.query('DROP TRIGGER rf07_fail ON notice; DROP FUNCTION rf07_fail()');}
    });
    await t.test('lectura/escritura comparten presupuestos existentes por cuenta',async()=>{
      const id=await sightings.createSighting(owner.account.id,{...draft,kind:'sighting'}),current=await own(id),limit=createNoticeLimits({RASTRO_PREVIEW_LIMIT:'1',RASTRO_PUBLISH_LIMIT:'1'});
      const options={headers:{cookie:owner.cookie,origin:'http://localhost:3000'}};
      assert.equal((await noticeHttp(pool,auth,limit,'cases').own(new Request('http://localhost:3000/api/cases/invalid/own',options),'invalid')).status,404);
      assert.equal((await noticeHttp(pool,auth,limit,'sightings').own(new Request('http://localhost:3000/api/sightings/'+id+'/own',options),id)).status,429);
      const mutation={method:'PATCH',headers:{...options.headers,'content-type':'application/json'},body:JSON.stringify({input:draft,revisions:current.revisions})};
      assert.equal((await noticeHttp(pool,auth,limit,'cases').update(new Request('http://localhost:3000/api/cases/invalid',mutation),'invalid')).status,404);
      assert.equal((await noticeHttp(pool,auth,limit,'sightings').update(new Request('http://localhost:3000/api/sightings/'+id,mutation),id)).status,429);
    });
    await t.test('móvil/escritorio: carga privada, errores/conexión, conflicto, guardado y permisos de ficha',async()=>{
      const browser=await chromium.launch({headless:true,args:['--use-angle=swiftshader','--enable-unsafe-swiftshader']}),evidence=path.resolve('test-results/cu04-sightings');await mkdir(evidence,{recursive:true});
      try{for(const device of ['desktop','mobile']){
        const caseId=await cases.create(other.account.id,{...draft,kind:'loss'}),id=await photoSighting(caseId),parent=await cases.readOwn(other.account.id,caseId);await cases.close(other.account.id,caseId,parent.revisions);
        const parentBefore=await parentSnapshot(caseId),browserBase=base.replace('127.0.0.1','localhost');
        const context=await browser.newContext({locale:'es-ES',viewport:device==='desktop'?{width:1280,height:720}:{width:360,height:800}});
        try{
          await context.addCookies([{name:ctx.authCookies.sessionToken.name,value:owner.value,url:browserBase}]);
          let failSave=false,holdParent=false;let releaseParent=()=>{};
          const parentReady=new Promise<void>(resolve=>{releaseParent=resolve;});
          await context.route('**/api/**',async route=>{if(holdParent&&route.request().url().includes('/api/cases/'+caseId+'/own?view=actions'))await parentReady;if(route.request().method()==='PATCH'&&failSave){failSave=false;return route.abort('failed');}if(['PATCH','POST'].includes(route.request().method())){const response=await route.fetch({headers:{...route.request().headers(),origin:'http://localhost:3000'}});return route.fulfill({response});}return route.continue();});
          const page=await context.newPage(),errors:string[]=[];page.on('pageerror',error=>errors.push(error.message));
          await page.goto(browserBase+'/avisos/'+id);await page.getByRole('link',{name:'Editar avistamiento',exact:true}).click();await page.getByLabel('Especie',{exact:true}).waitFor();
          assert.equal(await page.getByLabel('Fecha y hora',{exact:true}).inputValue(),'2026-11-20T12:15');assert.equal(await page.getByLabel('Latitud',{exact:true}).inputValue(),String(draft.position.latitude));assert.equal(await page.locator('input[type=file]').count(),1);assert.equal(await page.getByRole('button',{name:'Cerrar caso',exact:true}).count(),0);
          const png=await sharp({create:{width:80,height:40,channels:3,background:'#315d47'}}).png().toBuffer();
          await exercisePhotoEditor(page,png,async()=>(await pool.query('SELECT storage_key FROM notice_photo WHERE notice_id=$1',[id])).rows[0]?.storage_key??null);
          const publicBefore=await (await request('/api/cases/'+id)).json();await page.getByLabel('Latitud',{exact:true}).fill('41.380022345');await page.getByRole('button',{name:'Guardar cambios',exact:true}).click();await page.waitForURL(browserBase+'/avisos/'+id);assert.deepEqual(await (await request('/api/cases/'+id)).json(),publicBefore,'Normalizar datetime-local no debe cambiar la entrada temporal original.');
          await page.getByRole('link',{name:'Editar avistamiento',exact:true}).click();await page.locator('input[type=file]').setInputFiles({name:'pending.png',mimeType:'image/png',buffer:png});await page.getByLabel('Especie',{exact:true}).fill('');await page.getByRole('button',{name:'Guardar cambios',exact:true}).click();await page.getByRole('heading',{name:'No se han guardado los cambios'}).waitFor();assert.equal(await page.getByLabel('Descripción',{exact:true}).inputValue(),draft.description);
          await page.getByLabel('Especie',{exact:true}).fill('Gato');await page.getByLabel('Descripción',{exact:true}).fill('Texto conservado '+device);
          failSave=true;await page.getByRole('button',{name:'Guardar cambios',exact:true}).click();await page.getByText('No se pudo confirmar el guardado.',{exact:false}).waitFor();assert.equal(await page.getByLabel('Descripción',{exact:true}).inputValue(),'Texto conservado '+device);
          const latest=await own(id);await sightings.replace(owner.account.id,id,latest.revisions,{...draft,event:latest.event,description:'Cambio en otra pestaña'});
          await page.getByRole('button',{name:'Guardar cambios',exact:true}).click();await page.getByText('El aviso ha cambiado desde que lo abriste.',{exact:false}).waitFor();assert.equal(await page.getByLabel('Descripción',{exact:true}).inputValue(),'Texto conservado '+device);
          assert.equal(await page.locator('input[type=file]').evaluate((el:HTMLInputElement)=>el.files?.[0]?.name),'pending.png');
          assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));await page.screenshot({path:path.join(evidence,device+'-conflict.png'),fullPage:true});
          await page.getByRole('link',{name:'Volver a cargar la versión actual',exact:false}).click();await page.getByLabel('Descripción',{exact:true}).waitFor();assert.equal(await page.getByLabel('Descripción',{exact:true}).inputValue(),'Cambio en otra pestaña');
          await page.getByLabel('Descripción',{exact:true}).fill('Corrección confirmada '+device);await page.locator('.map-canvas[data-map-ready="true"]').waitFor();await page.getByText('La zona verde es la que se publicará.',{exact:false}).waitFor();await page.screenshot({path:path.join(evidence,device+'-edit.png'),fullPage:true});
          await page.getByRole('button',{name:'Guardar cambios',exact:true}).focus();await page.keyboard.press('Enter');await page.waitForURL(browserBase+'/avisos/'+id);await page.getByText('Corrección confirmada '+device,{exact:true}).waitFor();await page.locator('img.loss-photo').waitFor();await page.locator('.map-canvas[data-map-ready="true"]').waitFor();
          assert.equal((await (await request('/api/cases/'+id)).json()).event_source.at.local,'2026-11-20T12:15:00.000');assert.deepEqual(await parentSnapshot(caseId),parentBefore);assert(!(await page.content()).includes(String(draft.position.longitude)));await page.screenshot({path:path.join(evidence,device+'-saved.png'),fullPage:true});assert.deepEqual(errors,[]);
          // Navegación cliente: no conservar la acción autorizada del aviso anterior.
          holdParent=true;const parentActions=page.waitForResponse(response=>response.url().includes('/api/cases/'+caseId+'/own?view=actions'));
          await page.getByRole('link',{name:'Consultar el caso vinculado (cerrado)',exact:true}).click();await page.getByRole('heading',{name:'Pérdida · Perro'}).waitFor();
          assert.equal(await page.getByRole('link',{name:'Editar caso',exact:true}).count(),0);assert.equal(await page.getByRole('link',{name:'Editar avistamiento',exact:true}).count(),0);releaseParent();assert.equal((await parentActions).status(),404);
          for(const visitor of [null,other,suspended]){
            const guest=await browser.newContext();try{
              if(visitor)await guest.addCookies([{name:ctx.authCookies.sessionToken.name,value:visitor.value,url:browserBase}]);
              const publicPage=await guest.newPage(),sessionResponse=publicPage.waitForResponse(response=>response.url().endsWith('/api/session'));
              const ownResponse=visitor===other?publicPage.waitForResponse(response=>response.url().includes('/own?view=actions')):null;
              await publicPage.goto(browserBase+'/avisos/'+id);await publicPage.getByRole('link',{name:'Consultar el caso vinculado (cerrado)',exact:true}).waitFor();
              await sessionResponse;if(ownResponse)assert.equal((await ownResponse).status(),404);
              assert.equal(await publicPage.getByRole('link',{name:'Editar avistamiento',exact:true}).count(),0);
            }finally{await guest.close();}
          }
        }finally{await context.close();}
      }}finally{await browser.close();}
    });
    assert(await count()>0);
  }finally{await pool.end();}
});
