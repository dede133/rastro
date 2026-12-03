import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { Pool } from 'pg';
import { chromium } from 'playwright-core';
import { createTestAccount } from './helpers/accounts.ts';
import { caseStore } from '../src/server/model/cases.ts';
import { migrate } from '../src/server/model/migrate.ts';
import type { EventInput } from '../src/server/model/time.ts';
import type { NoticeKind,PublicResults } from '../src/shared/cases.ts';
if(!/^rastro-ras004-test-[a-f0-9]{12}$/.test(process.env.RAS002_TEST_PROJECT??'')||process.env.PGHOST!=='127.0.0.1'||process.env.PGDATABASE!=='rastro_ras002_test')throw new Error('Base aislada obligatoria.');
const base=process.env.RAS003_HTTP_URL!;
if(!/^http:\/\/127\.0\.0\.1:\d+$/.test(base))throw new Error('Servidor aislado obligatorio.');
const browserBase=base.replace('127.0.0.1','localhost');
const pool=new Pool({password:process.env.POSTGRES_PASSWORD}),store=caseStore(pool);
const position={longitude:2.180012345,latitude:41.380012345};
const exact:EventInput={kind:'exact',at:{local:'2026-10-25T02:30',offset:'+01:00'},zone:'Europe/Madrid'};
const day:EventInput={kind:'approximate',day:'2026-10-25',zone:'Europe/Madrid'};
const interval:EventInput={kind:'approximate',start:{local:'2026-10-24T23:00'},end:{local:'2026-10-25T00:00'} ,zone:'Europe/Madrid'};
const pointQuery=(at:string)=>new URLSearchParams({from:at,to:at}).toString();
const read=async(query=''):Promise<PublicResults>=>{const response=await fetch(base+'/api/cases'+(query?'?'+query:''));assert.equal(response.status,200,await response.clone().text());return response.json();};
const ids=(result:PublicResults)=>result.items.map(row=>row.id).sort();

test('RAS-006 RF08/09/10/16, CU03/CU09: consulta pública combinada y copia de enlace',async t=>{
  try{
    await migrate(pool);const author=await createTestAccount(pool,'Alias sintético RAS-006');
    const fixtures:Record<string,string>={};
    async function create(kind:NoticeKind,species='Perro',event:EventInput=exact,description='Aviso sintético RAS-006'){
      const input={species,event,description,position};return kind==='sighting'?store.createSighting(author,{...input,kind}):store.create(author,{...input,kind});
    }
    for(const kind of ['loss','finding','sighting'] as const){
      fixtures[kind+'Exact']=await create(kind);fixtures[kind+'Day']=await create(kind,'Perro',day);fixtures[kind+'Range']=await create(kind,'Perro',interval);fixtures[kind+'Unknown']=await create(kind,'Perro',{kind:'unknown'});
      fixtures[kind+'Partial']=await create(kind,'Perro de agua');fixtures[kind+'Cat']=await create(kind,'Gato');
    }
    await pool.query('UPDATE notice SET species=$1 WHERE id=$2',['  pErRo  ',fixtures.lossExact]);
    const closed=await create('loss','Caso cerrado'),own=await store.readOwn(author,closed);await store.close(author,closed,own.revisions);
    const linked=await store.createSighting(author,{species:'Vinculado',description:'Avistamiento de caso cerrado',position,event:exact,kind:'sighting'});
    // Vínculo histórico: se creó antes del cierre; preparar así otro caso para comprobar su conservación.
    const parent=await create('finding','Responsable');const child=await store.createSighting(author,{species:'Vinculado',description:'Aportación vinculada visible',position,event:exact,kind:'sighting',caseId:parent});const parentOwn=await store.readOwn(author,parent);await store.close(author,parent,parentOwn.revisions);
    await t.test('tipos y especie: texto completo parametrizado, espacios/mayúsculas en ambos lados y sin modificar datos',async()=>{
      for(const kind of ['loss','finding','sighting'] as const){
        const result=await read(new URLSearchParams({kind,species:'  PERRO  '}).toString());
        assert.deepEqual(ids(result),['Exact','Day','Range','Unknown'].map(name=>fixtures[kind+name]).sort());
        assert(!result.items.some(row=>row.id===fixtures[kind+'Partial']));
      }
      assert.equal((await read('species=Per')).items.length,0);assert.equal((await read(new URLSearchParams({species:"Perro' OR 1=1 --"}).toString())).items.length,0);
      assert.equal((await read('species=GATO')).items.length,3);
      assert.equal((await pool.query('SELECT species FROM notice WHERE id=$1',[fixtures.lossExact])).rows[0].species,'  pErRo  ');
    });
    await t.test('solapamiento inclusivo, finales exclusivos de días, desconocidos y tiempo del hecho',async()=>{
      const midnight=await read('species=Perro&'+pointQuery('2026-10-25T00:00'));
      assert.deepEqual(ids(midnight),['loss','finding','sighting'].flatMap(kind=>[fixtures[kind+'Day'],fixtures[kind+'Range']]).sort());
      assert.equal((await read('species=Perro&'+pointQuery('2026-10-26T00:00'))).items.length,0,'El final de un día es exclusivo.');
      const exactQuery=new URLSearchParams({species:'Perro',from:'2026-10-25T02:30',to:'2026-10-25T02:30',fromOffset:'+01:00',toOffset:'+01:00'}).toString();
      assert.deepEqual(ids(await read(exactQuery)),['loss','finding','sighting'].flatMap(kind=>[fixtures[kind+'Day'],fixtures[kind+'Exact']]).sort());
      assert.equal((await read('species=Perro&'+pointQuery('2026-12-03T12:00'))).items.length,0,'No filtrar por publicación.');
      for(const kind of ['loss','finding','sighting'])assert((await read('species=Perro')).items.some(row=>row.id===fixtures[kind+'Unknown']));
      const next=await create('sighting','Límite', {kind:'exact',at:{local:'2026-10-26T00:00'}});
      assert.deepEqual(ids(await read('species=Límite&from=2026-10-25T23:00&to=2026-10-26T00:00')),[next]);
    });
    await t.test('DST: día de 23/25 horas y dos instantes distintos en una hora repetida',async()=>{
      const spring=await create('sighting','Primavera',{kind:'approximate',day:'2026-03-29'});
      const springData=await store.readPublic(spring);assert.equal(Date.parse(springData!.event_end!)-Date.parse(springData!.event_start!),23*3600000);
      assert.deepEqual(ids(await read('species=Primavera&'+pointQuery('2026-03-29T23:59'))),[spring]);assert.equal((await read('species=Primavera&'+pointQuery('2026-03-30T00:00'))).items.length,0);
      const autumn=await store.readPublic(fixtures.sightingDay);assert.equal(Date.parse(autumn!.event_end!)-Date.parse(autumn!.event_start!),25*3600000);
      const first=await read('kind=sighting&species=Perro&from=2026-10-25T02:30&to=2026-10-25T02:30&fromOffset=%2B02:00&toOffset=%2B02:00');assert(!first.items.some(row=>row.id===fixtures.sightingExact));
      const both=await read('kind=sighting&species=Perro&from=2026-10-25T02:30&to=2026-10-25T02:30&fromOffset=%2B02:00&toOffset=%2B01:00');assert(both.items.some(row=>row.id===fixtures.sightingExact));
    });
    await t.test('radio combinado: centro público, límite incluido e invariancia intracelda',async()=>{
      const id=fixtures.findingExact,origin={longitude:2.2,latitude:41.38};
      const distance=Number((await pool.query('SELECT ST_Distance(public_center,ST_Transform(ST_SetSRID(ST_MakePoint($1,$2),4326),25831)) d FROM notice WHERE id=$3',[origin.longitude,origin.latitude,id])).rows[0].d);
      const queries=[distance-0.01,distance,distance+0.01].map(radius=>new URLSearchParams({kind:'finding',species:'Perro',from:'2026-10-25T02:30',to:'2026-10-25T02:30',fromOffset:'+01:00',toOffset:'+01:00',longitude:String(origin.longitude),latitude:String(origin.latitude),radius:String(radius)}).toString());
      const before=await Promise.all(queries.map(read));assert.deepEqual(before.map(result=>result.items.some(row=>row.id===id)),[false,true,true]);
      const publicBefore=await store.readPublic(id),current=await store.readOwn(author,id);
      const coordinates=(await pool.query('SELECT ST_AsGeoJSON(ST_Transform(ST_SetSRID(ST_MakePoint((cell_x+0.99)*500,(cell_y+0.5)*500),25831),4326))::json p FROM notice WHERE id=$1',[id])).rows[0].p.coordinates;
      await store.replace(author,id,current.revisions,{species:'Perro',description:current.description,event:current.event,position:{longitude:coordinates[0],latitude:coordinates[1]}});
      assert.deepEqual(await Promise.all(queries.map(read)),before);assert.deepEqual(await store.readPublic(id),publicBefore);
      const [longitude,latitude]=publicBefore!.center.coordinates;assert((await read(`longitude=${longitude}&latitude=${latitude}&radius=0.1&kind=finding`)).items.some(row=>row.id===id));
      assert(!(await read(`longitude=${position.longitude}&latitude=${position.latitude}&radius=0.1&kind=finding`)).items.some(row=>row.id===id));
    });
    await t.test('validación, visibilidad/cierre y contrato de pérdidas conservado',async()=>{
      for(const query of ['kind=unknown','species=','species='+('x'.repeat(81)),'kind=loss&kind=finding','from=2026-10-25T02:30&to=2026-10-25T03:00','from=2026-03-29T02:30&to=2026-03-29T04:00','from=2026-01-02T00:00&to=2026-01-01T00:00','from=2026-01-01T00:00','latitude=41&radius=1','state=closed'])assert.equal((await fetch(base+'/api/cases?'+query)).status,400,query);
      for(const query of ['kind=loss','species=Perro','from=2026-01-01T00:00&to=2026-01-02T00:00'])assert.equal((await fetch(base+'/api/losses?'+query)).status,400);
      const old=await (await fetch(base+'/api/losses')).json();assert(old.items.every((row:{case_kind:string})=>row.case_kind==='loss'));assert(!old.items.some((row:{id:string})=>row.id===closed));
      assert.equal((await fetch(base+'/avisos/'+closed)).status,200);assert((await read('species=Vinculado')).items.some(row=>row.id===child));
      const hidden=fixtures.sightingCat;await pool.query("UPDATE notice SET visibility='hidden' WHERE id=$1",[hidden]);assert(!(await read('species=Gato')).items.some(row=>row.id===hidden));assert.equal((await fetch(base+'/api/cases/'+hidden)).status,404);
      await pool.query("UPDATE notice SET visibility='hidden' WHERE id=$1",[parent]);const publicChild=await store.readPublic(child);assert.equal(publicChild!.linked_case_id,null);assert(!JSON.stringify(await read('species=Vinculado')).includes(parent));
      for(const result of [await read(),await read('kind=sighting')])for(const value of [String(position.longitude),String(position.latitude),'privateRevision','private_revision','storage_key'])assert(!JSON.stringify(result).includes(value));
    });
    const paginated:string[]=[];
    await t.test('orden estable y páginas de 25 con filtros, sin duplicados',async()=>{
      for(let index=0;index<30;index++)paginated.push(await create('sighting','Paginación sintética',{kind:'unknown'},'Fila '+index));
      await pool.query('UPDATE notice SET published_at=$1 WHERE id=ANY($2::uuid[])',['2026-12-01T00:00:00Z',paginated]);
      const first=await read('species=Paginación+sintética'),second=await read('species=Paginación+sintética&page=2');
      assert.equal(first.items.length,25);assert.equal(first.hasMore,true);assert.equal(second.items.length,5);assert.equal(second.hasMore,false);assert.deepEqual([...first.items,...second.items].map(row=>row.id),[...paginated].sort());
      assert.deepEqual(await read('species=Paginación+sintética'),first);
    });
    await t.test('móvil/escritorio: combinar/restablecer/paginar, sincronía de mapa/listado y respuestas antiguas',async()=>{
      const browser=await chromium.launch({headless:true,args:['--use-angle=swiftshader','--enable-unsafe-swiftshader']}),evidence=path.resolve('test-results/ras006');await mkdir(evidence,{recursive:true});
      try{for(const device of ['desktop','mobile']){
        const context=await browser.newContext({locale:'es-ES',viewport:device==='desktop'?{width:1280,height:720}:{width:360,height:800}});
        try{
          const page=await context.newPage(),errors:string[]=[];page.on('pageerror',error=>errors.push(error.message));
          await page.goto(browserBase+'/');await page.locator('summary').filter({hasText:'Filtrar avisos'}).click();await page.getByLabel('Especie',{exact:true}).fill('Paginación sintética');await page.getByRole('button',{name:'Aplicar filtros',exact:true}).click();await page.getByText('Página 1: 25 avisos.',{exact:false}).waitFor();
          await page.getByRole('button',{name:'Siguiente',exact:true}).click();await page.getByText('Página 2: 5 avisos.',{exact:false}).waitFor();
          await page.getByLabel('Tipo de aviso',{exact:true}).selectOption('sighting');await page.getByRole('button',{name:'Aplicar filtros',exact:true}).click();await page.getByText('Página 1: 25 avisos.',{exact:false}).waitFor();
          await page.getByRole('button',{name:'Restablecer filtros',exact:true}).click();await page.getByText('Página 1:',{exact:false}).waitFor();assert.equal(await page.getByLabel('Especie',{exact:true}).inputValue(),'');assert.equal(await page.getByLabel('Tipo de aviso',{exact:true}).inputValue(),'');
          await page.getByLabel('Tipo de aviso',{exact:true}).selectOption('loss');await page.getByLabel('Especie',{exact:true}).fill('PERRO');await page.getByLabel('Desde',{exact:true}).fill('2026-10-25T00:00');await page.getByLabel('Hasta',{exact:true}).fill('2026-10-25T00:00');
          const publicZone=await store.readPublic(fixtures.lossDay),[longitude,latitude]=publicZone!.center.coordinates;
          await page.getByLabel('Latitud',{exact:true}).fill(String(latitude));await page.getByLabel('Longitud',{exact:true}).fill(String(longitude));await page.getByLabel('Radio en metros',{exact:true}).fill('0.1');await page.getByRole('button',{name:'Aplicar filtros',exact:true}).click();await page.getByText('Página 1: 2 avisos.',{exact:false}).waitFor();assert.equal(await page.locator('.loss-list>li').count(),2);await page.locator('.map-canvas[data-map-ready="true"]').waitFor();assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));await page.screenshot({path:path.join(evidence,device+'-filters.png'),fullPage:true});
          await page.getByLabel('Hasta',{exact:true}).fill('2026-10-24T00:00');await page.getByRole('button',{name:'Aplicar filtros',exact:true}).click();await page.locator('.error-message[role="alert"]').waitFor();assert.equal(await page.getByLabel('Especie',{exact:true}).inputValue(),'PERRO');assert.equal(await page.locator('.loss-list>li').count(),0);assert.equal(await page.locator('.map-canvas').count(),0);
          await page.getByRole('button',{name:'Restablecer filtros',exact:true}).click();await page.getByText('Página 1:',{exact:false}).waitFor();
          const oldPayload=await read('kind=loss');oldPayload.items=[{...oldPayload.items[0],description:'Respuesta antigua que no debe aparecer'}];
          await page.evaluate(payload=>{const original=window.fetch;const w=window as typeof window&{releaseOld?:()=>void};window.fetch=(input,init)=>String(input).includes('species=Respuesta+lenta')?new Promise<Response>(resolve=>{w.releaseOld=()=>resolve(new Response(JSON.stringify(payload),{headers:{'content-type':'application/json'}}));}):original(input,init);},oldPayload);
          await page.getByLabel('Especie',{exact:true}).fill('Respuesta lenta');await page.getByRole('button',{name:'Aplicar filtros',exact:true}).click();await page.getByRole('status').filter({hasText:'Buscando avisos'}).waitFor();
          await page.getByLabel('Especie',{exact:true}).fill('Gato');await page.getByRole('button',{name:'Aplicar filtros',exact:true}).click();await page.getByText('Página 1: 2 avisos.',{exact:false}).waitFor();
          await page.evaluate(()=>{(window as typeof window&{releaseOld?:()=>void}).releaseOld?.();});await page.evaluate(()=>new Promise<void>(resolve=>requestAnimationFrame(()=>resolve())));
          assert.equal(await page.getByText('Respuesta antigua que no debe aparecer',{exact:true}).count(),0);assert.equal(await page.locator('.loss-list>li').count(),2);assert.deepEqual(errors,[]);
          await page.getByLabel('Especie',{exact:true}).fill('Sin resultados sintéticos');await page.getByRole('button',{name:'Aplicar filtros',exact:true}).click();await page.getByRole('heading',{name:'No hay avisos con estos criterios'}).waitFor();
        }finally{await context.close();}
      }}finally{await browser.close();}
    });
    await t.test('RF16: copia confirmada, enlace estable sin parámetros, fallo/ausencia de clipboard y ocultos',async()=>{
      const browser=await chromium.launch({headless:true,args:['--use-angle=swiftshader','--enable-unsafe-swiftshader']}),evidence=path.resolve('test-results/ras006');
      try{for(const device of ['desktop','mobile']){
        const context=await browser.newContext({locale:'es-ES',viewport:device==='desktop'?{width:1280,height:720}:{width:360,height:800}});
        try{
          await context.addInitScript(()=>{Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async(value:string)=>{const w=window as typeof window&{clipboardFails?:boolean;copied?:string};if(w.clipboardFails)throw new Error('Synthetic denial');w.copied=value;}}});});
          const page=await context.newPage();await page.goto(browserBase+'/avisos/'+closed+'?token=synthetic#session');await page.getByText('Caso cerrado',{exact:true}).waitFor();await page.getByRole('button',{name:'Copiar enlace público',exact:true}).click();await page.getByText('Enlace público copiado.',{exact:true}).waitFor();
          assert.equal(await page.evaluate(()=>(window as typeof window&{copied?:string}).copied),browserBase+'/avisos/'+closed);
          await page.evaluate(()=>{(window as typeof window&{clipboardFails?:boolean}).clipboardFails=true;});await page.getByRole('button',{name:'Copiar enlace público',exact:true}).click();const field=page.getByLabel('Enlace público del aviso',{exact:true});await field.waitFor();assert.equal(await field.inputValue(),browserBase+'/avisos/'+closed);assert.equal(await page.getByText('Enlace público copiado.',{exact:true}).count(),0);assert(await field.evaluate((input:HTMLInputElement)=>input.readOnly));assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));await page.screenshot({path:path.join(evidence,device+'-copy-fallback.png'),fullPage:true});
          await page.evaluate(()=>Object.defineProperty(navigator,'clipboard',{configurable:true,value:undefined}));await page.getByRole('button',{name:'Copiar enlace público',exact:true}).click();await page.getByText('No se pudo copiar.',{exact:false}).waitFor();
        }finally{await context.close();}
      }}finally{await browser.close();}
      await pool.query("UPDATE notice SET visibility='hidden' WHERE id=$1",[closed]);const hidden=await fetch(base+'/avisos/'+closed);assert.equal(hidden.status,404);assert(!(await hidden.text()).includes('Copiar enlace público'));
      assert((await read('kind=sighting')).items.some(row=>row.id===linked));
    });
  }finally{await pool.end();}
});
