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
if(!/^rastro-ras004-test-[a-f0-9]{12}$/.test(process.env.RAS002_TEST_PROJECT??'')||process.env.PGHOST!=='127.0.0.1'||process.env.PGDATABASE!=='rastro_ras002_test')throw new Error('Base aislada obligatoria.');
const base=process.env.RAS003_HTTP_URL!;
if(!/^http:\/\/127\.0\.0\.1:\d+$/.test(base))throw new Error('Servidor aislado obligatorio.');
const pool=new Pool({password:process.env.POSTGRES_PASSWORD}),store=caseStore(pool);
const draft={species:'Perro',description:'Caso sintético RAS-005',position:{longitude:2.180012345,latitude:41.380012345},event:{kind:'unknown' as const}};
const auth=createAuth(pool,{BETTER_AUTH_SECRET:process.env.RAS003_TEST_SECRET});
async function request(url:string,method='GET',body?:unknown,cookie='') {
  return fetch(base+url,{method,headers:{cookie,origin:'http://localhost:3000','content-type':'application/json'},...(body===undefined?{}:{body:JSON.stringify(body)})});
}
const snapshot=async(id:string)=>(await pool.query('SELECT to_jsonb(n) n,to_jsonb(c) c,to_jsonb(p) p FROM notice n JOIN animal_case c ON c.notice_id=n.id JOIN private_location p ON p.notice_id=n.id WHERE n.id=$1',[id])).rows[0];
test('RAS-005: edición/cierre HTTP, privacidad, concurrencia y navegador aislados',async t=>{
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
    const owner=await fixture('ras005-owner'),other=await fixture('ras005-other');
    await pool.query("UPDATE local_account SET role='admin' WHERE id=$1",[other.account.id]);
    const own=async(id:string)=>(await (await request('/api/cases/'+id+'/own','GET',undefined,owner.cookie)).json());
    for(const kind of ['loss','finding'] as const){
      await t.test(kind+': edición, permisos, invariancia, zona y cierre con foto intacta',async()=>{
        // Publicación multipart real: copia tratada por el servidor y volumen aislado.
        const form=new FormData();form.set('payload',JSON.stringify({...draft,kind}));
        // PNG sintético, sin información personal.
        const png=await sharp({create:{width:40,height:30,channels:3,background:'#315d47'}}).png().toBuffer();
        form.set('photo',new Blob([png],{type:'image/png'}),'fixture.png');
        const created=await fetch(base+'/api/cases',{method:'POST',headers:{cookie:owner.cookie,origin:'http://localhost:3000'},body:form});assert.equal(created.status,201,created.ok?'':await created.text());
        const {id}=await created.json(),url='/api/cases/'+id;
        let current=await own(id);assert.deepEqual(current.position,draft.position);
        const actions=await request(url+'/own?view=actions','GET',undefined,owner.cookie);assert.equal(actions.headers.get('cache-control'),'no-store');assert(actions.headers.get('vary')?.split(',').some(value=>value.trim().toLowerCase()==='cookie'));assert.deepEqual(await actions.json(),{state:current.state,revisions:current.revisions});
        const image=await (await request(url+'/image')).arrayBuffer();assert(image.byteLength>0);
        const photo=(await pool.query('SELECT * FROM notice_photo WHERE notice_id=$1',[id])).rows[0];
        const before=await snapshot(id),publicBefore=await (await request(url)).json();
        for(const cookie of ['',other.cookie]){
          assert.equal((await request(url+'/own','GET',undefined,cookie)).status,cookie?404:401);
          assert.equal((await request(url,'PATCH',{input:draft,revisions:current.revisions},cookie)).status,cookie?404:401);
          assert.equal((await request(url+'/close','POST',{revisions:current.revisions},cookie)).status,cookie?404:401);
        }
        assert.deepEqual(await snapshot(id),before);
        assert.equal((await fetch(base+url,{method:'PATCH',headers:{cookie:owner.cookie,origin:'https://example.test','content-type':'application/json'},body:JSON.stringify({input:draft,revisions:current.revisions})})).status,403);
        for(const input of [{...draft,species:''},{...draft,event:{kind:'exact',at:{local:'2026-03-29T02:30'}}},{...draft,photo:null},{...draft,authorId:other.account.id}])assert.equal((await request(url,'PATCH',{input,revisions:current.revisions},owner.cookie)).status,400);
        assert.deepEqual(await snapshot(id),before);
        const listedBefore=await (await request('/api/cases')).json();
        const coordinates=(await pool.query('SELECT ST_AsGeoJSON(ST_Transform(ST_SetSRID(ST_MakePoint((cell_x+0.99)*500,(cell_y+0.5)*500),25831),4326))::json p FROM notice WHERE id=$1',[id])).rows[0].p.coordinates;
        const moved={...draft,position:{longitude:coordinates[0],latitude:coordinates[1]}};
        assert.equal((await request(url,'PATCH',{input:moved,revisions:current.revisions},owner.cookie)).status,200);
        assert.deepEqual(await (await request(url)).json(),publicBefore);assert.deepEqual(await (await request('/api/cases')).json(),listedBefore);
        assert.equal((await own(id)).revisions.privateRevision,current.revisions.privateRevision+1);
        assert.equal((await request(url,'PATCH',{input:draft,revisions:current.revisions},owner.cookie)).status,409);
        assert.equal((await request(url+'/close','POST',{revisions:current.revisions},owner.cookie)).status,409);
        current=await own(id);
        const changed={...moved,species:'Gato',description:'Corrección pública sintética',event:{kind:'approximate' as const,day:'2026-10-25',zone:'Europe/Madrid'},position:{longitude:2.3,latitude:41.4}};
        assert.equal((await request(url,'PATCH',{input:changed,revisions:current.revisions},owner.cookie)).status,200);
        const after=await (await request(url)).json();assert.notDeepEqual(after.cell,publicBefore.cell);assert.equal(after.public_revision,publicBefore.public_revision+1);assert.equal(after.published_at,publicBefore.published_at);assert.equal(after.event_source.day,'2026-10-25');
        assert.deepEqual((await pool.query('SELECT * FROM notice_photo WHERE notice_id=$1',[id])).rows[0],photo);
        current=await own(id);
        const concurrent=await Promise.all(['A','B'].map(description=>request(url,'PATCH',{input:{...changed,description},revisions:current.revisions},owner.cookie)));
        assert.deepEqual(concurrent.map(response=>response.status).sort(),[200,409]);
        current=await own(id);const beforeClose=await snapshot(id);
        assert.equal((await request(url+'/close','POST',{revisions:current.revisions},owner.cookie)).status,200);
        const closed=await snapshot(id);assert.equal(closed.c.state,'closed');assert(closed.c.closed_at);assert.equal(closed.n.public_revision,beforeClose.n.public_revision+1);assert.notEqual(closed.n.public_updated_at,beforeClose.n.public_updated_at);assert.deepEqual(closed.p,beforeClose.p);
        assert.equal((await request(url+'/close','POST',{revisions:current.revisions},owner.cookie)).status,200);assert.deepEqual(await snapshot(id),closed);
        assert.equal((await (await request(url)).json()).state,'closed');assert(!(await (await request('/api/cases')).json()).items.some((item:{id:string})=>item.id===id));
        assert.deepEqual(await (await request(url+'/image')).arrayBuffer(),image);
        const html=await (await fetch(base+'/avisos/'+id)).text();for(const secret of [String(draft.position.longitude),String(draft.position.latitude),'privateRevision'])assert(!html.includes(secret));
        // Editar conserva cierre y visibilidad administrativa, incluso desde petición directa.
        await pool.query("UPDATE notice SET visibility='hidden' WHERE id=$1",[id]);current=await own(id);
        assert.equal((await request(url,'PATCH',{input:{...changed,description:'Corrección de caso cerrado oculto'},revisions:current.revisions},owner.cookie)).status,200);
        assert.equal((await snapshot(id)).c.state,'closed');assert.equal((await snapshot(id)).n.visibility,'hidden');assert.equal((await request(url)).status,404);assert.equal((await request(url+'/image')).status,404);
      });
    }
    await t.test('fallo SQL al cerrar revierte estado, fecha y revisión; cuenta suspendida rechazada',async()=>{
      const id=await store.create(owner.account.id,{...draft,kind:'loss'}),before=await snapshot(id),current=await own(id);
      await pool.query(`CREATE FUNCTION ras005_fail() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'synthetic'; END $$; CREATE TRIGGER ras005_fail BEFORE UPDATE ON notice FOR EACH ROW EXECUTE FUNCTION ras005_fail()`);
      try{assert.equal((await request('/api/cases/'+id,'PATCH',{input:{...draft,description:'No debe persistir'},revisions:current.revisions},owner.cookie)).status,503);assert.deepEqual(await snapshot(id),before);assert.equal((await request('/api/cases/'+id+'/close','POST',{revisions:current.revisions},owner.cookie)).status,503);assert.deepEqual(await snapshot(id),before);}finally{await pool.query('DROP TRIGGER ras005_fail ON notice; DROP FUNCTION ras005_fail()');}
      await pool.query("UPDATE local_account SET state='suspended' WHERE id=$1",[other.account.id]);
      assert.equal((await request('/api/cases/'+id+'/own','GET',undefined,other.cookie)).status,403);
    });
    await t.test('móvil/escritorio: formulario compartido, errores, conflicto y confirmación de cierre',async()=>{
      const browser=await chromium.launch({headless:true,args:['--use-angle=swiftshader','--enable-unsafe-swiftshader']});
      const evidence=path.resolve('test-results/cu04-cases');await mkdir(evidence,{recursive:true});
      try{for(const [device,kind] of [['desktop','loss'],['mobile','finding']] as const){
        const id=await store.create(owner.account.id,{...draft,kind,event:{kind:'exact',at:{local:'2026-11-20T12:15:00.000'},zone:'Europe/Madrid'}});
        const browserBase=base.replace('127.0.0.1','localhost');
        const context=await browser.newContext({locale:'es-ES',viewport:device==='desktop'?{width:1280,height:720}:{width:360,height:800}});
        try{
          await context.addCookies([{name:ctx.authCookies.sessionToken.name,value:owner.value,url:browserBase}]);
          await context.route('**/api/**',async route=>{if(['POST','PATCH'].includes(route.request().method())){const response=await route.fetch({headers:{...route.request().headers(),origin:'http://localhost:3000'}});return route.fulfill({response});}return route.continue();});
          const page=await context.newPage(),errors:string[]=[];page.on('pageerror',error=>errors.push(error.message));
          await page.goto(browserBase+'/avisos/'+id);await page.getByRole('link',{name:'Editar caso',exact:true}).click();
          await page.getByLabel('Especie',{exact:true}).waitFor();assert.equal(await page.getByLabel('Especie',{exact:true}).inputValue(),'Perro');assert.equal(await page.getByLabel('Fecha y hora',{exact:true}).inputValue(),'2026-11-20T12:15');assert.equal(await page.getByLabel('Latitud',{exact:true}).inputValue(),String(draft.position.latitude));assert.equal(await page.locator('input[type=file]').count(),1);
          const png=await sharp({create:{width:80,height:40,channels:3,background:'#315d47'}}).png().toBuffer();
          await exercisePhotoEditor(page,png,async()=>(await pool.query('SELECT storage_key FROM notice_photo WHERE notice_id=$1',[id])).rows[0]?.storage_key??null);
          const publicBeforeMove=await (await request('/api/cases/'+id)).json();
          await page.getByLabel('Latitud',{exact:true}).fill('41.380022345');await page.getByRole('button',{name:'Guardar cambios',exact:true}).click();await page.waitForURL(browserBase+'/avisos/'+id);
          assert.deepEqual(await (await request('/api/cases/'+id)).json(),publicBeforeMove,'Solo mover dentro de celda conserva también la entrada temporal original que el navegador normaliza.');
          await page.getByRole('link',{name:'Editar caso',exact:true}).click();await page.getByLabel('Especie',{exact:true}).waitFor();
          await page.locator('input[type=file]').setInputFiles({name:'pending.png',mimeType:'image/png',buffer:png});await page.getByLabel('Especie',{exact:true}).fill('');await page.getByRole('button',{name:'Guardar cambios',exact:true}).click();await page.getByRole('heading',{name:'No se han guardado los cambios'}).waitFor();assert.equal(await page.getByLabel('Descripción',{exact:true}).inputValue(),draft.description);
          await page.getByLabel('Especie',{exact:true}).fill('Gato');await page.getByLabel('Descripción',{exact:true}).fill('Texto conservado ante conflicto');
          const current=await own(id);await store.replace(owner.account.id,id,current.revisions,{...draft,event:current.event,description:'Edición desde otra pestaña'});
          await page.getByRole('button',{name:'Guardar cambios',exact:true}).click();await page.getByText('El aviso ha cambiado desde que lo abriste.',{exact:false}).waitFor();assert.equal(await page.getByLabel('Descripción',{exact:true}).inputValue(),'Texto conservado ante conflicto');
          assert.equal(await page.locator('input[type=file]').evaluate((el:HTMLInputElement)=>el.files?.[0]?.name),'pending.png');
          await page.screenshot({path:path.join(evidence,device+'-conflict.png'),fullPage:true});
          await page.getByRole('link',{name:'Volver a cargar la versión actual',exact:false}).click();await page.getByLabel('Especie',{exact:true}).waitFor();assert.equal(await page.getByLabel('Descripción',{exact:true}).inputValue(),'Edición desde otra pestaña');
          await page.getByLabel('Descripción',{exact:true}).fill('Corrección confirmada '+device);await page.locator('.map-canvas[data-map-ready="true"]').waitFor();await page.getByText('La zona verde es la que se publicará.',{exact:false}).waitFor();assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
          await page.screenshot({path:path.join(evidence,device+'-edit.png'),fullPage:true});
          await page.getByRole('button',{name:'Guardar cambios',exact:true}).focus();await page.keyboard.press('Enter');await page.waitForURL(browserBase+'/avisos/'+id);await page.getByText('Corrección confirmada '+device,{exact:true}).waitFor();assert.equal((await (await request('/api/cases/'+id)).json()).event_source.at.local,'2026-11-20T12:15:00.000');
          await page.getByRole('button',{name:'Cerrar caso',exact:true}).click();await page.getByRole('button',{name:'Cancelar',exact:true}).click();assert.equal((await (await request('/api/cases/'+id)).json()).state,'active');
          await page.getByRole('button',{name:'Cerrar caso',exact:true}).click();await page.screenshot({path:path.join(evidence,device+'-close-confirm.png'),fullPage:true});
          await page.getByRole('button',{name:'Confirmar cierre',exact:true}).click();await page.getByText('Caso cerrado',{exact:true}).waitFor();assert.equal(await page.getByRole('button',{name:'Cerrar caso',exact:true}).count(),0);await page.screenshot({path:path.join(evidence,device+'-closed.png'),fullPage:true});
          assert.deepEqual(errors,[]);
          const guest=await browser.newContext();try{const publicPage=await guest.newPage();await publicPage.goto(browserBase+'/avisos/'+id);await publicPage.getByText('Caso cerrado',{exact:true}).waitFor();assert.equal(await publicPage.getByRole('link',{name:'Editar caso',exact:true}).count(),0);assert(!(await publicPage.content()).includes(String(draft.position.longitude)));}finally{await guest.close();}
        }finally{await context.close();}
      }}finally{await browser.close();}
      console.log('RAS005_VISUAL_EVIDENCE',evidence);
    });
  }finally{await pool.end();}
});
