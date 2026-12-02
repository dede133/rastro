import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { makeSignature } from 'better-auth/crypto';
import { chromium,type Page } from 'playwright-core';
import { createAuth } from '../src/server/auth/auth.ts';
import { authAccess } from '../src/server/auth/access.ts';
import { noticeHttp } from '../src/server/notices/http.ts';
import { createNoticeLimits } from '../src/server/notices/limits.ts';
import { caseStore } from '../src/server/model/cases.ts';
import { lossStore } from '../src/server/model/losses.ts';
import { migrate } from '../src/server/model/migrate.ts';
import type { PublicLoss } from '../src/shared/losses.ts';

if(!/^rastro-ras004-test-[a-f0-9]{12}$/.test(process.env.RAS002_TEST_PROJECT??'')||process.env.PGHOST!=='127.0.0.1'||process.env.PGDATABASE!=='rastro_ras002_test')throw new Error('Base aislada obligatoria.');
const base=process.env.RAS003_HTTP_URL!;
if(!/^http:\/\/127\.0\.0\.1:\d+$/.test(base))throw new Error('Servidor HTTP aislado obligatorio.');
const secret=process.env.RAS003_TEST_SECRET!;
const pool=new Pool({password:process.env.POSTGRES_PASSWORD,max:5});
const auth=createAuth(pool,{BETTER_AUTH_SECRET:secret}),access=authAccess(pool,auth),store=lossStore(pool);
const draft={species:'Perro',description:'Pérdida sintética RAS-004',position:{longitude:2.180012345,latitude:41.380012345},event:{kind:'unknown' as const}};
const publicKeys=['id','author_alias','case_kind','state','species','description','event_kind','event_start','event_end','event_end_inclusive','event_zone','event_source','cell_x','cell_y','location_approximate','grid_version','center','cell','public_revision','published_at','public_updated_at'].sort();
async function request(path:string,body?:unknown,headers?:Headers) {
  const allHeaders=new Headers(headers);allHeaders.set('origin','http://localhost:3000');
  if(body!==undefined)allHeaders.set('content-type','application/json');
  return fetch(base+path,{method:body===undefined?'GET':'POST',headers:allHeaders,...(body===undefined?{}:{body:JSON.stringify(body)})});
}
const count=async()=>(await pool.query('SELECT count(*)::int n FROM notice')).rows[0].n;
async function assertZoneFramed(page:Page) {
  await page.locator('.map-canvas[data-map-ready="true"]').waitFor();
  const image=await page.locator('.map-canvas canvas').screenshot();
  const drawnRatio=await page.evaluate(async encoded=>{
    const image=await createImageBitmap(await(await fetch('data:image/png;base64,'+encoded)).blob());
    const canvas=document.createElement('canvas');canvas.width=image.width;canvas.height=image.height;
    const context=canvas.getContext('2d')!;context.drawImage(image,0,0);const data=context.getImageData(0,0,canvas.width,canvas.height).data;
    // No depende del color de la zona: el fixture no carga cartografía de fondo.
    let drawn=0;for(let index=0;index<data.length;index+=4)if([0,1,2].some(channel=>Math.abs(data[index+channel]-data[channel])>8))drawn++;
    return drawn/(data.length/4);
  },image.toString('base64'));
  assert(drawnRatio>0.01,'La celda pública debe estar visible y tener un tamaño legible, no quedar fuera de la vista o reducida a unos píxeles.');
}

test('RAS-004: publicación y consulta reales en recursos aislados; sesiones sintéticas',async t=>{
  try {
    await migrate(pool);
    const context=await auth.$context;
    async function fixture(label:string) {
      const user=await context.internalAdapter.createUser({name:'Nombre privado '+label,email:label+'@example.test',emailVerified:true},{method:'oauth',oauth:{providerId:'google'}});
      await context.internalAdapter.createAccount({userId:user.id,providerId:'google',accountId:'synthetic-'+label});
      const session=await context.internalAdapter.createSession(user.id,false);assert(session);
      const cookie=encodeURIComponent(session.token+'.'+await makeSignature(session.token,secret));
      const headers=new Headers({cookie:context.authCookies.sessionToken.name+'='+cookie});
      const resolved=await access.resolve(headers);assert(resolved.state==='active');const local=resolved.account;
      return {user,session,headers,local,cookie};
    }
    const owner=await fixture('ras004-owner'),other=await fixture('ras004-other');
    const created:string[]=[];
    await t.test('rechaza ausencia/firma falsa y origen ajeno sin guardar',async()=>{
      const before=await count();
      assert.equal((await request('/api/losses',draft)).status,401);
      assert.equal((await request('/api/losses',draft,new Headers({cookie:'better-auth.session_token=forged.invalid'}))).status,401);
      const response=await fetch(base+'/api/losses',{method:'POST',headers:{...Object.fromEntries(owner.headers),origin:'https://untrusted.example','content-type':'application/json'},body:JSON.stringify(draft)});
      assert.equal(response.status,403);assert.equal(await count(),before);
    });
    await t.test('validación por campo y autoría inyectada: sin escrituras parciales',async()=>{
      const before=await count();
      for(const [field,value] of Object.entries({species:{...draft,species:''},description:{...draft,description:'x'.repeat(4001)},position:{...draft,position:{longitude:200,latitude:41}},event:{...draft,event:{kind:'exact',at:{local:'2026-03-29T02:30'}}},form:{...draft,authorId:other.local.id}})) {
        const response=await request('/api/losses',value,owner.headers);assert.equal(response.status,400);assert((await response.json()).fields[field]);
      }
      const oversized=await fetch(base+'/api/losses',{method:'POST',headers:{...Object.fromEntries(owner.headers),origin:'http://localhost:3000','content-type':'application/json'},body:' '.repeat(25000)});
      assert.equal(oversized.status,400);assert.equal(await count(),before);
    });
    await t.test('guarda cuatro precisiones, autoría de sesión y posición privada; ficha/HTML explícitos',async()=>{
      const events=[{kind:'unknown'},{kind:'exact',at:{local:'2026-11-20T12:00:01.123'}},{kind:'approximate',day:'2026-03-29'},
        {kind:'approximate',start:{local:'2026-10-25T02:45',offset:'+02:00'},end:{local:'2026-10-25T02:15',offset:'+01:00'}}];
      for(const event of events) {
        const response=await request('/api/losses',{...draft,event},owner.headers);assert.equal(response.status,201);
        const payload=await response.json();assert.deepEqual(Object.keys(payload),['id']);created.push(payload.id);
        const privateRow=(await pool.query('SELECT n.author_id,ST_X(p.position) longitude,ST_Y(p.position) latitude FROM notice n JOIN private_location p ON p.notice_id=n.id WHERE n.id=$1',[payload.id])).rows[0];
        assert.equal(privateRow.author_id,owner.local.id);assert.equal(privateRow.longitude,draft.position.longitude);assert.equal(privateRow.latitude,draft.position.latitude);
        const publicResponse=await request('/api/losses/'+payload.id);assert.equal(publicResponse.status,200);
        const notice:PublicLoss=await publicResponse.json();assert.deepEqual(Object.keys(notice).sort(),publicKeys);assert.equal(notice.event_kind,event.kind);
        assert.deepEqual(notice.event_source,{...event,zone:'Europe/Madrid'});assert.equal(notice.location_approximate,true);
        const serialized=JSON.stringify(notice);
        for(const forbidden of [String(draft.position.longitude),String(draft.position.latitude),owner.user.email,owner.user.id,owner.local.id,'private_revision','private_updated_at','Nombre privado','synthetic-ras004-owner'])assert(!serialized.includes(forbidden));
        const html=await (await fetch(base+'/avisos/'+payload.id)).text();assert(html.includes(draft.description));
        for(const forbidden of [String(draft.position.longitude),String(draft.position.latitude),owner.user.email,owner.local.id,'private_updated_at'])assert(!html.includes(forbidden));
      }
      assert.equal((await (await request('/api/losses/'+created[0])).json()).event_start,null);
      assert.equal((await (await request('/api/losses/'+created[1])).json()).event_start.startsWith('2026-11-20 11:00:01.123'),true);
    });
    await t.test('previsualiza la misma celda; radio usa centro público e invariancia privada intracelda',async()=>{
      const preview=await request('/api/losses/preview-location',{position:draft.position},owner.headers);assert.equal(preview.status,200);
      const zone=await preview.json(),before=await (await request('/api/losses/'+created[0])).json();
      assert.deepEqual(Object.keys(zone).sort(),['cell','center']);assert.deepEqual(zone.cell,before.cell);
      const center=before.center.coordinates;
      const near=await (await request(`/api/losses?longitude=${center[0]}&latitude=${center[1]}&radius=0.1`)).json();assert(near.items.some((item:PublicLoss)=>item.id===created[0]));
      const edgeOrigin={longitude:2.2,latitude:41.38};
      const distance=(await pool.query('SELECT ST_Distance(public_center,ST_Transform(ST_SetSRID(ST_MakePoint($1,$2),4326),25831)) d FROM notice WHERE id=$3',[edgeOrigin.longitude,edgeOrigin.latitude,created[0]])).rows[0].d;
      for(const [radius,included] of [[distance-0.01,false],[distance,true],[distance+0.01,true]] as const){const value=await (await request(`/api/losses?longitude=${edgeOrigin.longitude}&latitude=${edgeOrigin.latitude}&radius=${radius}`)).json();assert.equal(value.items.some((item:PublicLoss)=>item.id===created[0]),included);}
      const precise=await (await request(`/api/losses?longitude=${draft.position.longitude}&latitude=${draft.position.latitude}&radius=0.1`)).json();assert(!precise.items.some((item:PublicLoss)=>item.id===created[0]));
      const alternate=(await pool.query('SELECT ST_AsGeoJSON(ST_Transform(ST_SetSRID(ST_MakePoint((cell_x+0.99)*500,(cell_y+0.5)*500),25831),4326))::json p FROM notice WHERE id=$1',[created[0]])).rows[0].p.coordinates;
      const own=await store.readOwnPosition(owner.local.id,created[0]);
      await store.replace(owner.local.id,created[0],{publicRevision:before.public_revision,privateRevision:own.privateRevision},{...draft,position:{longitude:alternate[0],latitude:alternate[1]}});
      assert.deepEqual(await (await request('/api/losses/'+created[0])).json(),before);
      assert.deepEqual((await (await request(`/api/losses?longitude=${center[0]}&latitude=${center[1]}&radius=0.1`)).json()).items,near.items);
    });
    await t.test('orden/mapa/listado paginados; cerrados fuera del listado y ocultos sin ficha',async()=>{
      const all=await (await request('/api/losses')).json();assert.equal(all.items.length,4);assert.equal(all.hasMore,false);
      assert.equal((await request('/api/losses?radius=0')).status,400);assert.equal((await request('/api/losses?authorId=forged')).status,400);
      await pool.query("UPDATE animal_case SET state='closed',closed_at=now() WHERE notice_id=$1",[created[3]]);
      assert.equal((await (await request('/api/losses/'+created[3])).json()).state,'closed');
      await pool.query("UPDATE notice SET visibility='hidden' WHERE id=$1",[created[2]]);
      assert.equal((await request('/api/losses/'+created[2])).status,404);
      const listed=await (await request('/api/losses')).json();assert.equal(listed.items.length,2);
      assert.equal((await request('/api/losses/'+randomUUID())).status,404);
      const paginationIds:string[]=[];
      try {
        for(let index=0;index<26;index++)paginationIds.push(await store.create(owner.local.id,{...draft,description:'Fixture de paginación '+index}));
        const first=await (await request('/api/losses')).json(),second=await (await request('/api/losses?page=2')).json();
        assert.equal(first.items.length,25);assert.equal(first.hasMore,true);assert.equal(second.items.length,3);assert.equal(second.hasMore,false);
        assert.equal(new Set([...first.items,...second.items].map((item:PublicLoss)=>item.id)).size,28);
      }finally{await pool.query("UPDATE notice SET visibility='hidden' WHERE id=ANY($1::uuid[])",[paginationIds]);}
    });
    await t.test('segunda cuenta/admin sin precisión ajena; suspensión con cookie abierta impide publicar',async()=>{
      await pool.query("UPDATE local_account SET role='admin' WHERE id=$1",[other.local.id]);
      assert.deepEqual(await (await request('/api/losses/'+created[0],undefined,other.headers)).json(),await (await request('/api/losses/'+created[0])).json());
      await assert.rejects(store.readOwnPosition(other.local.id,created[0]));
      const before=await count();await pool.query("UPDATE local_account SET state='suspended' WHERE id=$1",[other.local.id]);
      assert.equal((await request('/api/losses',draft,other.headers)).status,403);assert.equal(await count(),before);
      assert.equal((await request('/api/losses',draft,other.headers)).status,401);
    });
    await t.test('fallo al persistir: 503 controlado sin éxito ni aviso parcial',async()=>{
      const before=await count();
      await pool.query(`CREATE FUNCTION ras004_test_fail() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'synthetic-private-write-error'; END $$;
        CREATE TRIGGER ras004_test_fail BEFORE INSERT ON private_location FOR EACH ROW EXECUTE FUNCTION ras004_test_fail()`);
      try {const response=await request('/api/losses',draft,owner.headers);assert.equal(response.status,503);assert.deepEqual(await response.json(),{error:'No se pudo completar la solicitud. Vuelve a intentarlo.'});assert.equal(await count(),before);}
      finally{await pool.query('DROP TRIGGER ras004_test_fail ON private_location; DROP FUNCTION ras004_test_fail()');}
    });
    await t.test('navegador: publicar, confirmar y abrir como visitante; móvil, teclado y sin mapa base',async()=>{
      const browserBase=base.replace('127.0.0.1','localhost');
      const browser=await chromium.launch({headless:true,args:['--use-angle=swiftshader','--enable-unsafe-swiftshader']});
      try {
        const context=await browser.newContext({viewport:{width:1280,height:720}});
        // El puerto aleatorio del transporte de pruebas conserva el origen canónico del piloto.
        await context.route('**/api/**',async route=>{
          if(route.request().method()!=='POST'){await route.continue();return;}
          const response=await route.fetch({headers:{...route.request().headers(),origin:'http://localhost:3000'}});
          await route.fulfill({response});
        });
        await context.addCookies([{name:(await auth.$context).authCookies.sessionToken.name,value:owner.cookie,url:browserBase}]);
        const page=await context.newPage();const browserErrors:string[]=[];
        page.on('pageerror',error=>browserErrors.push(error.message));
        page.on('requestfailed',req=>browserErrors.push('requestfailed '+new URL(req.url()).pathname+' '+req.failure()?.errorText));
        page.on('response',response=>{if(response.status()>=400)browserErrors.push(String(response.status())+' '+new URL(response.url()).pathname);});
        page.on('console',message=>{if(message.type()==='error')browserErrors.push(message.text().slice(0,300));});
        await page.goto(browserBase+'/perdidas/nueva');
        try{await page.getByLabel('Especie',{exact:true}).waitFor({timeout:15000});}
        catch{const session=await page.evaluate(async()=>{const response=await fetch('/api/session');return {status:response.status,state:(await response.json()).state};});throw new Error(JSON.stringify({session,visible:(await page.locator('body').innerText()).slice(0,1000),browserErrors}));}
        await page.getByRole('button',{name:'Publicar pérdida',exact:true}).click();
        await page.getByRole('heading',{name:'No se ha confirmado la publicación'}).waitFor();
        await page.getByLabel('Especie',{exact:true}).fill('Gato');
        await page.getByLabel('Descripción',{exact:true}).fill('Pérdida publicada desde navegador aislado');
        await page.locator('.map-canvas[data-map-ready="true"]').waitFor();
        await page.getByRole('button',{name:'Usar centro del mapa',exact:true}).focus();
        await page.getByRole('button',{name:'Usar centro del mapa',exact:true}).press('Enter');
        await page.waitForFunction(()=>Boolean(document.querySelector<HTMLInputElement>('#position')?.value));
        assert.notEqual(await page.getByLabel('Latitud',{exact:true}).inputValue(),'');
        await page.getByLabel('Latitud',{exact:true}).fill('41.600012345');await page.getByLabel('Longitud',{exact:true}).fill('2.500012345');
        await page.getByText('La zona verde es la que se publicará.',{exact:false}).waitFor();
        await assertZoneFramed(page);
        await page.getByLabel('Latitud',{exact:true}).fill('41.380012345');await page.getByLabel('Longitud',{exact:true}).fill('2.180012345');
        try{await page.getByText('La zona verde es la que se publicará.',{exact:false}).waitFor({timeout:15000});}
        catch{throw new Error(JSON.stringify({phase:'preview',visible:(await page.locator('body').innerText()).slice(-1600),browserErrors}));}
        await assertZoneFramed(page);
        assert.equal(await page.locator('[aria-invalid="true"]').count(),0);

        await page.getByRole('button',{name:'Publicar pérdida',exact:true}).click();
        await page.waitForURL('**/avisos/**');
        await page.getByRole('heading',{name:'Pérdida · Gato',exact:true}).waitFor();
        const href=new URL(page.url()).pathname;
        const guest=await browser.newContext({viewport:{width:1280,height:720}}),publicPage=await guest.newPage();
        await publicPage.goto(browserBase+href);await publicPage.getByRole('heading',{name:'Pérdida · Gato',exact:true}).waitFor();
        assert(!(await publicPage.content()).includes('2.180012345'));
        await publicPage.locator('.map-canvas[data-map-ready="true"]').waitFor();

        await publicPage.setViewportSize({width:360,height:800});
        await publicPage.setViewportSize({width:1280,height:720});
        await publicPage.goto(browserBase);await publicPage.getByRole('link',{name:'Pérdida · Gato',exact:true}).waitFor();
        await publicPage.getByText('Mapa base sin configurar.',{exact:false}).waitFor();
        await publicPage.locator('.map-canvas[data-map-ready="true"]').waitFor();

        await publicPage.setViewportSize({width:360,height:800});
        assert(await publicPage.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth));
        await publicPage.keyboard.press('Tab');assert(await publicPage.evaluate(()=>document.activeElement?.tagName==='A'));
        await publicPage.getByRole('link',{name:'Pérdida · Gato',exact:true}).focus();await publicPage.keyboard.press('Enter');await publicPage.waitForURL('**/avisos/**');
        await page.goto(browserBase+'/perdidas/nueva');await page.setViewportSize({width:360,height:800});await page.getByLabel('Especie',{exact:true}).waitFor();
        await page.locator('.map-canvas[data-map-ready="true"]').waitFor();

        assert(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth));
        await context.close();await guest.close();
      }finally{await browser.close();}
    });
    await t.test('hallazgos: tipo/autor/estado, precisiones, validación, privacidad y consulta conjunta',async()=>{
      const storeCases=caseStore(pool),ids:string[]=[];
      const events=[{kind:'unknown'},{kind:'exact',at:{local:'2026-11-20T12:00:01.123'}},{kind:'approximate',day:'2026-03-29'},
        {kind:'approximate',start:{local:'2026-10-25T02:45',offset:'+02:00'},end:{local:'2026-10-25T02:15',offset:'+01:00'}}];
      const before=await count();
      assert.equal((await request('/api/cases',{...draft,kind:'finding'})).status,401);
      const untrusted=await fetch(base+'/api/cases',{method:'POST',headers:{...Object.fromEntries(owner.headers),origin:'https://invalid.example','content-type':'application/json'},body:JSON.stringify({...draft,kind:'finding'})});assert.equal(untrusted.status,403);
      for(const invalid of [{...draft},{...draft,kind:'sighting'},{...draft,kind:'finding',species:''},{...draft,kind:'finding',description:''},{...draft,kind:'finding',position:{latitude:91,longitude:2}},{...draft,kind:'finding',event:{kind:'approximate',start:{local:'2026-11-20T13:00'},end:{local:'2026-11-20T12:00'}}},{...draft,kind:'finding',authorId:other.local.id}])assert.equal((await request('/api/cases',invalid,owner.headers)).status,400);
      assert.equal((await request('/api/losses',{...draft,kind:'finding'},owner.headers)).status,400);assert.equal(await count(),before);
      for(const event of events){
        const response=await request('/api/cases',{...draft,kind:'finding',event},owner.headers);assert.equal(response.status,201);const {id}=await response.json();ids.push(id);
        const row=(await pool.query('SELECT n.author_id,c.kind,c.state,c.closed_at FROM notice n JOIN animal_case c ON c.notice_id=n.id WHERE n.id=$1',[id])).rows[0];assert.deepEqual(row,{author_id:owner.local.id,kind:'finding',state:'active',closed_at:null});
        const notice=await (await request('/api/cases/'+id)).json();assert.deepEqual(Object.keys(notice).sort(),publicKeys);assert.equal(notice.case_kind,'finding');assert.deepEqual(notice.event_source,{...event,zone:'Europe/Madrid'});
        const serialized=JSON.stringify(notice);for(const forbidden of [String(draft.position.longitude),String(draft.position.latitude),owner.local.id,owner.user.email,'private_revision'])assert(!serialized.includes(forbidden));
        assert.deepEqual(await (await request('/api/cases/'+id,undefined,other.headers)).json(),notice);
        assert.equal((await request('/api/losses/'+id)).status,404);assert.equal((await request('/api/losses/'+id+'/image')).status,404);
        await assert.rejects(storeCases.readOwnPosition(other.local.id,id));
      }
      const found=await storeCases.readPublic(ids[0]);assert(found);
      const [longitude,latitude]=found.center.coordinates;
      const query=`?longitude=${longitude}&latitude=${latitude}&radius=0.1`;
      const all=await (await request('/api/cases'+query)).json();assert(all.items.some((n:PublicLoss)=>n.case_kind==='loss'));assert(all.items.some((n:PublicLoss)=>n.id===ids[0]));
      const losses=await (await request('/api/losses'+query)).json();assert(losses.items.every((n:PublicLoss)=>n.case_kind==='loss'));
      assert(!(await (await request(`/api/cases?longitude=${draft.position.longitude}&latitude=${draft.position.latitude}&radius=0.1`)).json()).items.some((n:PublicLoss)=>n.id===ids[0]));
      const own=await storeCases.readOwnPosition(owner.local.id,ids[0]);
      const alternate=(await pool.query('SELECT ST_AsGeoJSON(ST_Transform(ST_SetSRID(ST_MakePoint((cell_x+0.99)*500,(cell_y+0.5)*500),25831),4326))::json p FROM notice WHERE id=$1',[ids[0]])).rows[0].p.coordinates;
      await storeCases.replace(owner.local.id,ids[0],{publicRevision:found.public_revision,privateRevision:own.privateRevision},{...draft,position:{longitude:alternate[0],latitude:alternate[1]}});assert.deepEqual(await storeCases.readPublic(ids[0]),found);
      await pool.query("UPDATE animal_case SET state='closed',closed_at=now() WHERE notice_id=$1",[ids[1]]);assert.equal((await (await request('/api/cases/'+ids[1])).json()).state,'closed');
      await pool.query("UPDATE notice SET visibility='hidden' WHERE id=$1",[ids[2]]);assert.equal((await request('/api/cases/'+ids[2])).status,404);assert.equal((await fetch(base+'/avisos/'+ids[2])).status,404);
      const listed=await (await request('/api/cases')).json();assert(!listed.items.some((n:PublicLoss)=>[ids[1],ids[2]].includes(n.id)));
      const more:string[]=[];try{
        for(let i=0;i<26;i++)more.push(await storeCases.create(owner.local.id,{...draft,kind:i%2?'loss':'finding',description:'Paginación mixta '+i}));
        const first=await (await request('/api/cases')).json(),second=await (await request('/api/cases?page=2')).json();assert.equal(first.items.length,25);assert(first.hasMore);assert(second.items.length>0);assert.equal(new Set([...first.items,...second.items].map((n:PublicLoss)=>n.id)).size,first.items.length+second.items.length);
      }finally{await pool.query("UPDATE notice SET visibility='hidden' WHERE id=ANY($1::uuid[])",[more]);}
      const counts=await count();await pool.query("UPDATE local_account SET state='suspended' WHERE id=$1",[owner.local.id]);
      assert.equal((await request('/api/cases',{...draft,kind:'finding'},owner.headers)).status,403);assert.equal(await count(),counts);await pool.query("UPDATE local_account SET state='active' WHERE id=$1",[owner.local.id]);
    });
    await t.test('presupuestos privados compartidos entre tipos y adaptadores; recuperación',async()=>{
      // Separate synthetic session after the suspension test revoked the first one.
      const actor=await fixture('shared-budgets');let now=0;
      const limit=createNoticeLimits({RASTRO_PUBLISH_LIMIT:'2',RASTRO_PREVIEW_LIMIT:'2',RASTRO_RATE_WINDOW_SECONDS:'3'},()=>now);
      const cases=noticeHttp(pool,auth,limit,'cases'),losses=noticeHttp(pool,auth,limit);
      const req=(data:unknown)=>new Request('http://localhost:3000/api/cases',{method:'POST',headers:{...Object.fromEntries(actor.headers),origin:'http://localhost:3000','content-type':'application/json'},body:JSON.stringify(data)});
      assert.equal((await cases.publish(req({...draft,kind:'finding'}))).status,201);assert.equal((await losses.publish(req(draft))).status,201);
      const before=await count();assert.equal((await cases.publish(req({...draft,kind:'loss'}))).status,429);assert.equal((await losses.publish(req(draft))).status,429);assert.equal(await count(),before);
      assert.equal((await cases.preview(req({position:draft.position}))).status,200);assert.equal((await losses.preview(req({position:draft.position}))).status,200);assert.equal((await cases.preview(req({position:draft.position}))).status,429);
      now=3000;assert.equal((await cases.publish(req({...draft,kind:'finding'}))).status,201);assert.equal((await losses.preview(req({position:draft.position}))).status,200);
    });
  }finally{await pool.end();}
});
