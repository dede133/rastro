import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { Pool } from 'pg';
import sharp from 'sharp';
import { chromium } from 'playwright-core';
import { makeSignature } from 'better-auth/crypto';
import { createAuth } from '../src/server/auth/auth.ts';
import { authAccess } from '../src/server/auth/access.ts';
import { caseStore } from '../src/server/model/cases.ts';
import { noticeHttp } from '../src/server/notices/http.ts';
import { createNoticeLimits } from '../src/server/notices/limits.ts';
import { migrate } from '../src/server/model/migrate.ts';
if(!/^rastro-ras004-test-[a-f0-9]{12}$/.test(process.env.RAS002_TEST_PROJECT??'')||process.env.PGHOST!=='127.0.0.1'||process.env.PGDATABASE!=='rastro_ras002_test')throw new Error('Base aislada obligatoria.');
const base=process.env.RAS003_HTTP_URL!;
if(!/^http:\/\/127\.0\.0\.1:\d+$/.test(base))throw new Error('Servidor aislado obligatorio.');
const pool=new Pool({password:process.env.POSTGRES_PASSWORD}),store=caseStore(pool);
const draft={kind:'sighting' as const,species:'Perro',description:'Avistamiento sintético RAS-005',position:{longitude:2.180012345,latitude:41.380012345},event:{kind:'approximate' as const,day:'2026-10-25',zone:'Europe/Madrid'}};
const auth=createAuth(pool,{BETTER_AUTH_SECRET:process.env.RAS003_TEST_SECRET});
async function request(url:string,method='GET',body?:unknown,cookie='') {
  return fetch(base+url,{method,headers:{cookie,origin:'http://localhost:3000','content-type':'application/json'},...(body===undefined?{}:{body:JSON.stringify(body)})});
}
async function withPhoto(input:unknown,cookie:string) {
  const png=await sharp({create:{width:40,height:30,channels:3,background:'#315d47'}}).png().toBuffer(),form=new FormData();
  form.set('payload',JSON.stringify(input));form.set('photo',new Blob([png],{type:'image/png'}),'fixture.png');
  return fetch(base+'/api/sightings',{method:'POST',headers:{cookie,origin:'http://localhost:3000'},body:form});
}
const count=async()=>Number((await pool.query('SELECT count(*) FROM notice')).rows[0].count);

test('RAS-005-AVISTAMIENTOS: RF06/RF03/RF08, CU02 (referencia local CU05), RNF01/02/04/05/08/09 en recursos aislados',async t=>{
  try{
    await migrate(pool);const ctx=await auth.$context;
    async function fixture(label:string){
      const user=await ctx.internalAdapter.createUser({name:label,email:label+'@example.test',emailVerified:true},{method:'oauth',oauth:{providerId:'google'}});
      await ctx.internalAdapter.createAccount({userId:user.id,providerId:'google',accountId:'synthetic-'+label});
      const session=await ctx.internalAdapter.createSession(user.id,false);assert(session);
      const value=encodeURIComponent(session.token+'.'+await makeSignature(session.token,process.env.RAS003_TEST_SECRET!));
      const cookie=ctx.authCookies.sessionToken.name+'='+value;
      const resolved=await authAccess(pool,auth).resolve(new Headers({cookie}));assert(resolved.state==='active');
      return {value,cookie,account:resolved.account};
    }
    const owner=await fixture('sighting-owner'),other=await fixture('sighting-other');
    const destinationOwner=await fixture('sighting-case-owner');
    let independent='';
    await t.test('independiente: guardado, subtipo sin caso, tiempo incierto y consulta pública sin precisión',async()=>{
      const response=await request('/api/sightings','POST',draft,owner.cookie);assert.equal(response.status,201,await response.clone().text());
      independent=(await response.json()).id;
      assert.equal((await pool.query('SELECT 1 FROM animal_case WHERE notice_id=$1',[independent])).rowCount,0);
      assert.equal((await pool.query('SELECT case_id FROM sighting WHERE notice_id=$1',[independent])).rows[0].case_id,null);
      const detail=await request('/api/cases/'+independent);assert.equal(detail.status,200);const data=await detail.json();
      assert.equal(data.case_kind,'sighting');assert.equal(data.state,null);assert.equal(data.linked_case_id,null);
      assert.equal(data.event_source.day,'2026-10-25');assert.equal(data.event_end_inclusive,false);
      const elapsed=Date.parse(data.event_end)-Date.parse(data.event_start);assert.equal(elapsed,25*60*60*1000);
      assert((await (await request('/api/cases')).json()).items.some((item:{id:string})=>item.id===independent));
      for(const url of ['/api/cases/'+independent,'/api/cases','/avisos/'+independent]){
        const body=await (await request(url)).text();
        for(const secret of [String(draft.position.longitude),String(draft.position.latitude),'private_revision','privateRevision','storage_key'])assert(!body.includes(secret),url+' '+secret);
      }
      assert.equal((await request('/api/losses/'+independent)).status,404);
      assert(!(await (await request('/api/losses')).json()).items.some((item:{id:string})=>item.id===independent));
      assert.equal((await request('/api/cases/'+independent+'/own','GET',undefined,owner.cookie)).status,404);
      // CU04-foto comprueba autoría/subtipo antes de recibir o validar el cuerpo.
      assert.equal((await request('/api/cases/'+independent,'PATCH',{input:draft,revisions:{publicRevision:1,privateRevision:1}},owner.cookie)).status,404);
      assert.equal((await request('/api/cases/'+independent+'/close','POST',{revisions:{publicRevision:1,privateRevision:1}},owner.cookie)).status,404);
    });
    await t.test('permisos, origen, campos inválidos y contratos heredados; ningún guardado parcial',async()=>{
      const before=await count();
      assert.equal((await request('/api/sightings','POST',draft)).status,401);
      assert.equal((await fetch(base+'/api/sightings',{method:'POST',headers:{cookie:owner.cookie,origin:'https://example.test','content-type':'application/json'},body:JSON.stringify(draft)})).status,403);
      for(const extra of [{species:''},{description:''},{position:{longitude:181,latitude:0}},{event:{kind:'exact',at:{local:'2026-03-29T02:30'}}},{authorId:other.account.id},{caseId:'bad'},{state:'closed'},{caseIds:[]}])
        assert.equal((await request('/api/sightings','POST',{...draft,...extra},owner.cookie)).status,400);
      assert.equal((await request('/api/cases','POST',draft,owner.cookie)).status,400);
      assert.equal((await request('/api/losses','POST',draft,owner.cookie)).status,400);
      await pool.query("UPDATE local_account SET state='suspended' WHERE id=$1",[other.account.id]);
      assert.equal((await request('/api/sightings','POST',draft,other.cookie)).status,403);
      await assert.rejects(store.createSighting(other.account.id,draft));
      assert.equal(await count(),before);
    });
    await t.test('fotografía compartida: transformación, metadatos, visibilidad propia y ruta losses intacta',async()=>{
      const png=await sharp({create:{width:50,height:30,channels:3,background:'#315d47'}}).withExif({IFD0:{Artist:'synthetic-private-marker'}}).png().toBuffer();
      const form=new FormData();form.set('payload',JSON.stringify(draft));form.set('photo',new Blob([png],{type:'image/png'}),'fixture.png');
      const response=await fetch(base+'/api/sightings',{method:'POST',headers:{cookie:owner.cookie,origin:'http://localhost:3000'},body:form});assert.equal(response.status,201,await response.clone().text());
      const {id}=await response.json(),image=await request('/api/cases/'+id+'/image');assert.equal(image.status,200);assert.equal(image.headers.get('content-type'),'image/webp');
      const bytes=Buffer.from(await image.arrayBuffer()),metadata=await sharp(bytes).metadata();
      assert.equal(metadata.format,'webp');assert.equal(metadata.width,50);assert.equal(metadata.height,30);assert(!metadata.exif);assert(!metadata.xmp);assert(!metadata.icc);assert(!bytes.includes(Buffer.from('synthetic-private-marker')));
      assert.equal((await request('/api/losses/'+id+'/image')).status,404);
      assert.equal((await request('/api/cases/'+id+'/image','HEAD')).status,200);
      await pool.query("UPDATE notice SET visibility='hidden' WHERE id=$1",[id]);
      assert.equal((await request('/api/cases/'+id)).status,404);assert.equal((await request('/api/cases/'+id+'/image')).status,404);
      const invalid=new FormData();invalid.set('payload',JSON.stringify(draft));invalid.set('photo',new Blob(['not a photo'],{type:'image/png'}),'invalid.png');
      const before=await count();assert.equal((await fetch(base+'/api/sightings',{method:'POST',headers:{cookie:owner.cookie,origin:'http://localhost:3000'},body:invalid})).status,400);assert.equal(await count(),before);
    });
    await t.test('cuota de publicación compartida con pérdidas/casos, incluso solicitudes rechazadas',async()=>{
      const limit=createNoticeLimits({RASTRO_PUBLISH_LIMIT:'1'}),before=await count();
      const options={method:'POST',headers:{cookie:owner.cookie,origin:'http://localhost:3000','content-type':'application/json'},body:JSON.stringify(draft)};
      assert.equal((await noticeHttp(pool,auth,limit,'losses').publish(new Request('http://localhost:3000/api/losses',options))).status,400);
      const limited=await noticeHttp(pool,auth,limit,'sightings').publish(new Request('http://localhost:3000/api/sightings',options));assert.equal(limited.status,429);assert(limited.headers.get('retry-after'));assert.equal(await count(),before);
    });
    await t.test('SQL: totalidad/exclusividad; fallo diferido revierte aviso, vínculo, posición y foto',async()=>{
      const caseId=await store.create(destinationOwner.account.id,{...draft,kind:'loss'}),parent=await store.readPublic(caseId),before=await count();
      const photosBefore=(await pool.query('SELECT count(*) FROM notice_photo')).rows[0].count;
      await pool.query(`CREATE FUNCTION sighting_fail() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'synthetic'; END $$; CREATE CONSTRAINT TRIGGER sighting_fail AFTER INSERT ON sighting DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION sighting_fail()`);
      try{assert.equal((await request('/api/sightings','POST',draft,owner.cookie)).status,503);assert.equal((await withPhoto({...draft,caseId},owner.cookie)).status,503);assert.equal(await count(),before);assert.equal((await pool.query('SELECT 1 FROM sighting WHERE case_id=$1',[caseId])).rowCount,0);assert.equal((await pool.query('SELECT count(*) FROM notice_photo')).rows[0].count,photosBefore);assert.deepEqual(await store.readPublic(caseId),parent);}finally{await pool.query('DROP TRIGGER sighting_fail ON sighting; DROP FUNCTION sighting_fail()');}
      const client=await pool.connect();
      try{for(const sql of ["DELETE FROM sighting WHERE notice_id=$1", "INSERT INTO animal_case(notice_id) VALUES($1)", "UPDATE notice SET kind='case' WHERE id=$1"]){
        await client.query('BEGIN');await client.query(sql,[independent]);await assert.rejects(client.query('COMMIT'));await client.query('ROLLBACK');
      }}finally{client.release();}
      assert.equal((await request('/api/cases/'+independent)).status,200);
    });
    await t.test('vínculos: pérdidas/hallazgos ajenos activos; cierre conserva avistamiento y ocultación omite relación',async()=>{
      for(const kind of ['loss','finding'] as const){
        const caseId=await store.create(destinationOwner.account.id,{...draft,kind});
        const before=await store.readPublic(caseId);
        const response=kind==='finding'?await withPhoto({...draft,caseId},owner.cookie):await request('/api/sightings','POST',{...draft,caseId},owner.cookie);assert.equal(response.status,201,await response.clone().text());
        const {id}=await response.json();assert.deepEqual(await store.readPublic(caseId),before,'El vínculo no cambia el caso.');
        assert.equal((await (await request('/api/cases/'+id)).json()).linked_case_id,caseId);
        const list=await (await request('/api/cases/'+caseId+'/sightings')).json();assert.deepEqual(list.items.map((row:{id:string})=>row.id),[id]);
        const own=await store.readOwn(destinationOwner.account.id,caseId);await store.close(destinationOwner.account.id,caseId,own.revisions);
        assert.equal((await request('/api/cases/'+id)).status,200);assert((await (await request('/api/cases')).json()).items.some((row:{id:string})=>row.id===id));
        assert.equal((await (await request('/api/cases/'+caseId+'/sightings')).json()).items[0].id,id);
        await pool.query("UPDATE notice SET visibility='hidden' WHERE id=$1",[caseId]);
        if(kind==='finding')assert.equal((await request('/api/cases/'+id+'/image')).status,200,'La foto del avistamiento no hereda la ocultación del caso.');
        const data=await (await request('/api/cases/'+id)).json();assert.equal(data.linked_case_id,null);assert.equal(data.linked_case_state,null);assert(!JSON.stringify(data).includes(caseId));
        assert(!(await (await request('/avisos/'+id)).text()).includes(caseId));
        assert.equal((await request('/api/cases/'+caseId+'/sightings')).status,404);
        const countBefore=await count();assert.equal((await request('/api/sightings','POST',{...draft,caseId},owner.cookie)).status,409);assert.equal(await count(),countBefore);
      }
      for(const caseId of [randomUUID(),independent])assert.equal((await request('/api/sightings','POST',{...draft,caseId},owner.cookie)).status,409);
      assert.equal((await request('/api/cases/'+independent+'/sightings')).status,404);
    });
    await t.test('decisión de Roger: nuevos vínculos a casos cerrados rechazados, con o sin foto; relacionados paginados',async()=>{
      for(const kind of ['loss','finding'] as const){
        const caseId=await store.create(destinationOwner.account.id,{...draft,kind});
        for(let index=0;index<26;index++)await store.createSighting(owner.account.id,{...draft,caseId,description:'Vinculado '+index});
        const first=await (await request('/api/cases/'+caseId+'/sightings')).json(),second=await (await request('/api/cases/'+caseId+'/sightings?page=2')).json();
        assert.equal(first.items.length,25);assert.equal(first.hasMore,true);assert.equal(second.items.length,1);assert.equal(second.hasMore,false);assert.equal(first.items[0].description,'Vinculado 25');
        const ids=new Set(first.items.map((row:{id:string})=>row.id));assert(second.items.every((row:{id:string})=>!ids.has(row.id)));
        const own=await store.readOwn(destinationOwner.account.id,caseId);await store.close(destinationOwner.account.id,caseId,own.revisions);const before=await count();
        assert.equal((await request('/api/sightings','POST',{...draft,caseId},owner.cookie)).status,409);
        const png=await sharp({create:{width:40,height:30,channels:3,background:'#315d47'}}).png().toBuffer(),form=new FormData();
        form.set('payload',JSON.stringify({...draft,caseId}));form.set('photo',new Blob([png],{type:'image/png'}),'fixture.png');
        const response=await fetch(base+'/api/sightings',{method:'POST',headers:{cookie:owner.cookie,origin:'http://localhost:3000'},body:form});assert.equal(response.status,409);assert.equal(await count(),before);
        const linked=await (await request('/api/cases/'+first.items[0].id)).json();assert.equal(linked.linked_case_state,'closed');assert.equal(linked.linked_case_id,caseId);
        assert((await (await request('/avisos/'+first.items[0].id)).text()).includes('(cerrado)'));
        await pool.query("UPDATE notice SET visibility='hidden' WHERE id=$1",[first.items[0].id]);
        assert(!(await (await request('/api/cases/'+caseId+'/sightings')).json()).items.some((row:{id:string})=>row.id===first.items[0].id));
        assert.equal((await request('/api/cases/'+caseId+'/sightings?page=0')).status,400);
      }
    });
    await t.test('concurrencia con cierre: rechaza el vínculo tras esperar, sin reabrir ni guardar parcialmente',async()=>{
      const caseId=await store.create(destinationOwner.account.id,{...draft,kind:'loss'}),client=await pool.connect();
      try{
        await client.query('BEGIN');await client.query('SELECT id FROM notice WHERE id=$1 FOR UPDATE',[caseId]);
        const pending=assert.rejects(store.createSighting(owner.account.id,{...draft,caseId}));
        const deadline=Date.now()+5000;let waiting=false;
        while(Date.now()<deadline){const result=await pool.query("SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock' AND query LIKE '%notice%'");if(result.rowCount){waiting=true;break;}await new Promise(resolve=>setTimeout(resolve,20));}
        assert(waiting);await client.query("UPDATE animal_case SET state='closed',closed_at=clock_timestamp() WHERE notice_id=$1",[caseId]);
        await client.query('UPDATE notice SET public_revision=public_revision+1,public_updated_at=clock_timestamp() WHERE id=$1',[caseId]);
        await client.query('COMMIT');await pending;
        assert.equal((await store.readPublic(caseId))?.state,'closed');assert.equal((await pool.query('SELECT 1 FROM sighting WHERE case_id=$1',[caseId])).rowCount,0);
      }finally{await client.query('ROLLBACK');client.release();}
    });
    await t.test('concurrencia: ocultación no deja publicar con un destino leído antes de esperar',async()=>{
      const caseId=await store.create(owner.account.id,{...draft,kind:'loss'}),client=await pool.connect();
      try{
        await client.query('BEGIN');await client.query("UPDATE notice SET visibility='hidden' WHERE id=$1",[caseId]);
        const pending=assert.rejects(store.createSighting(owner.account.id,{...draft,caseId}));
        // Esperar al bloqueo real, no a una pausa arbitraria.
        const deadline=Date.now()+5000;let waiting=false;
        while(Date.now()<deadline){const result=await pool.query("SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock' AND query LIKE '%notice%'");if(result.rowCount){waiting=true;break;}await new Promise(resolve=>setTimeout(resolve,20));}
        assert(waiting,'La publicación debe esperar a la fila de destino.');
        await client.query('COMMIT');await pending;
        assert.equal((await pool.query('SELECT 1 FROM sighting WHERE case_id=$1',[caseId])).rowCount,0);
      }finally{await client.query('ROLLBACK');client.release();}
    });
    await t.test('radio público y paginación conjunta de 25; momentos exactos y desconocidos',async()=>{
      for(const event of [{kind:'unknown' as const},{kind:'exact' as const,at:{local:'2026-10-25T02:30',offset:'+01:00'},zone:'Europe/Madrid'}]){
        const id=await store.createSighting(owner.account.id,{...draft,event});assert.equal((await (await request('/api/cases/'+id)).json()).event_kind,event.kind);
      }
      for(let index=0;index<26;index++)await store.createSighting(owner.account.id,{...draft,description:'Página '+index});
      const first=await (await request('/api/cases')).json(),second=await (await request('/api/cases?page=2')).json();
      assert.equal(first.items.length,25);assert.equal(first.hasMore,true);assert(second.items.length>0);
      const ids=new Set(first.items.map((item:{id:string})=>item.id));assert(second.items.every((item:{id:string})=>!ids.has(item.id)));
      const one=await (await request('/api/cases/'+independent)).json(),[longitude,latitude]=one.center.coordinates;
      const near=await (await request(`/api/cases?longitude=${longitude}&latitude=${latitude}&radius=1`)).json();assert(near.items.length>0);
      const far=await (await request('/api/cases?longitude=0&latitude=0&radius=1')).json();assert.equal(far.items.length,0);
    });
    await t.test('móvil/escritorio: entrada, errores con campos/foto conservados, guardado y consulta',async()=>{
      const browser=await chromium.launch({headless:true,args:['--use-angle=swiftshader','--enable-unsafe-swiftshader']});
      const evidence=path.resolve('test-results/ras005-sightings');await mkdir(evidence,{recursive:true});
      try{for(const device of ['desktop','mobile']){
        const browserBase=base.replace('127.0.0.1','localhost');
        const context=await browser.newContext({locale:'es-ES',viewport:device==='desktop'?{width:1280,height:720}:{width:360,height:800}});
        try{
          await context.addCookies([{name:ctx.authCookies.sessionToken.name,value:owner.value,url:browserBase}]);
          await context.route('**/api/**',async route=>{if(route.request().method()==='POST'){const response=await route.fetch({headers:{...route.request().headers(),origin:'http://localhost:3000'}});return route.fulfill({response});}return route.continue();});
          const page=await context.newPage(),errors:string[]=[];page.on('pageerror',error=>errors.push(error.message));
          await page.goto(browserBase+'/');await page.getByRole('link',{name:'Publicar avistamiento',exact:true}).click();
          await page.getByLabel('Especie',{exact:true}).fill('Perro');await page.getByLabel('Descripción',{exact:true}).fill('Observación de prueba '+device);
          await page.getByLabel('Latitud',{exact:true}).fill('41.380012345');await page.getByLabel('Longitud',{exact:true}).fill('2.180012345');
          await page.getByLabel('Precisión del momento',{exact:true}).selectOption('approximate');await page.getByLabel('Día aproximado',{exact:true}).fill('2026-10-25');
          const png=await sharp({create:{width:40,height:30,channels:3,background:'#315d47'}}).png().toBuffer();await page.getByLabel('Fotografía del animal',{exact:true}).setInputFiles({name:'fixture.png',mimeType:'image/png',buffer:png});
          await page.getByLabel('Especie',{exact:true}).fill('');await page.getByRole('button',{name:'Publicar avistamiento',exact:true}).click();await page.getByRole('heading',{name:'No se ha confirmado la publicación'}).waitFor();
          assert.equal(await page.getByLabel('Descripción',{exact:true}).inputValue(),'Observación de prueba '+device);assert.equal(await page.getByLabel('Día aproximado',{exact:true}).inputValue(),'2026-10-25');assert.equal(await page.getByLabel('Latitud',{exact:true}).inputValue(),'41.380012345');assert.equal(await page.locator('input[type=file]').evaluate((input:HTMLInputElement)=>input.files?.length),1);
          await page.getByLabel('Especie',{exact:true}).fill('Perro');await page.locator('.map-canvas[data-map-ready="true"]').waitFor();assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
          await page.screenshot({path:path.join(evidence,device+'-form.png'),fullPage:true});
          const saved=page.waitForResponse(response=>response.url().endsWith('/api/sightings')&&response.request().method()==='POST');
          await page.getByRole('button',{name:'Publicar avistamiento',exact:true}).focus();await page.keyboard.press('Enter');const response=await saved;assert.equal(response.status(),201);
          await page.waitForURL(/\/avisos\//);await page.getByRole('heading',{name:'Avistamiento · Perro'}).waitFor();assert.equal(await page.getByRole('button',{name:'Cerrar caso',exact:true}).count(),0);
          await page.locator('.map-canvas[data-map-ready="true"]').waitFor();await page.locator('img.loss-photo').waitFor();assert(!(await page.content()).includes('2.180012345'));assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));await page.screenshot({path:path.join(evidence,device+'-detail.png'),fullPage:true});
          const caseId=await store.create(destinationOwner.account.id,{...draft,kind:'finding'});
          await page.goto(browserBase+'/avisos/'+caseId);await page.getByRole('link',{name:'Añadir avistamiento a este caso',exact:true}).click();
          await page.getByLabel('Especie',{exact:true}).fill('Gato');await page.getByLabel('Descripción',{exact:true}).fill('Vinculación conservada '+device);
          await page.getByText('Avistamiento vinculado a',{exact:false}).waitFor();await page.getByLabel('Latitud',{exact:true}).fill('41.380012345');await page.getByLabel('Longitud',{exact:true}).fill('2.180012345');
          await page.locator('.map-canvas[data-map-ready="true"]').waitFor();await page.screenshot({path:path.join(evidence,device+'-linked-form.png'),fullPage:true});
          await page.getByRole('button',{name:'Publicar avistamiento',exact:true}).click();await page.waitForURL(/\/avisos\//);await page.getByRole('link',{name:'Consultar el caso vinculado',exact:true}).waitFor();const linkedId=page.url().split('/').at(-1)!;
          const own=await store.readOwn(destinationOwner.account.id,caseId);await store.close(destinationOwner.account.id,caseId,own.revisions);await page.reload();await page.getByRole('link',{name:'Consultar el caso vinculado (cerrado)',exact:true}).waitFor();assert.equal((await store.readPublic(linkedId))?.linked_case_id,caseId);
          await page.goto(browserBase+'/avisos/'+caseId);await page.getByRole('link',{name:'Avistamiento · Gato',exact:true}).waitFor();
          await page.locator('.map-canvas[data-map-ready="true"]').waitFor();await page.screenshot({path:path.join(evidence,device+'-linked-case.png'),fullPage:true});
          assert.equal(await page.getByRole('link',{name:'Añadir avistamiento a este caso',exact:true}).count(),0);
          const unavailableId=await store.create(destinationOwner.account.id,{...draft,kind:'loss'});await page.goto(browserBase+'/avistamientos/nuevo?caso='+unavailableId);await page.getByLabel('Especie',{exact:true}).fill('Perro');await page.getByLabel('Descripción',{exact:true}).fill('Texto conservado si se oculta');await page.getByLabel('Latitud',{exact:true}).fill('41.38');await page.getByLabel('Longitud',{exact:true}).fill('2.18');
          if(device==='desktop')await pool.query("UPDATE notice SET visibility='hidden' WHERE id=$1",[unavailableId]);else{const current=await store.readOwn(destinationOwner.account.id,unavailableId);await store.close(destinationOwner.account.id,unavailableId,current.revisions);}
          await page.getByRole('button',{name:'Publicar avistamiento',exact:true}).click();await page.getByRole('heading',{name:'No se ha confirmado la publicación'}).waitFor();
          assert.equal(await page.getByLabel('Descripción',{exact:true}).inputValue(),'Texto conservado si se oculta');assert(page.url().includes('caso='+unavailableId));
          await page.getByRole('button',{name:'Continuar como independiente',exact:false}).click();assert.equal(await page.getByLabel('Descripción',{exact:true}).inputValue(),'Texto conservado si se oculta');
          await page.getByRole('button',{name:'Publicar avistamiento',exact:true}).click();await page.waitForURL(/\/avisos\//);assert.equal(await page.getByRole('link',{name:'Consultar el caso vinculado',exact:false}).count(),0);
          await page.goto(browserBase+'/');await page.getByRole('heading',{name:'Pérdidas, hallazgos y avistamientos'}).waitFor();await page.locator('.map-canvas[data-map-ready="true"]').waitFor();await page.screenshot({path:path.join(evidence,device+'-list.png'),fullPage:false});assert.deepEqual(errors,[]);
        }finally{await context.close();}
      }}finally{await browser.close();}
    });
  }finally{await pool.end();}
});
