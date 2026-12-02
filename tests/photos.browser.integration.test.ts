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
import { migrate } from '../src/server/model/migrate.ts';

if(!/^rastro-ras004-test-[a-f0-9]{12}$/.test(process.env.RAS002_TEST_PROJECT??'')||process.env.PGHOST!=='127.0.0.1'||process.env.PGDATABASE!=='rastro_ras002_test')throw new Error('Base aislada obligatoria.');
const base=process.env.RAS003_HTTP_URL!.replace('127.0.0.1','localhost');
if(!/^http:\/\/localhost:\d+$/.test(base))throw new Error('Servidor aislado obligatorio.');
const pool=new Pool({password:process.env.POSTGRES_PASSWORD});
const evidence=path.resolve(process.env.RASTRO_PHOTO_EVIDENCE_DIR??'test-results/photos');
test('fotografías: formulario/ficha móvil y escritorio; datos y sesión sintéticos',async t=>{
  const browser=await chromium.launch({headless:true,args:['--use-angle=swiftshader','--enable-unsafe-swiftshader']});
  try{
    await migrate(pool);await mkdir(evidence,{recursive:true});
    const auth=createAuth(pool,{BETTER_AUTH_SECRET:process.env.RAS003_TEST_SECRET}),ctx=await auth.$context;
    const user=await ctx.internalAdapter.createUser({name:'Synthetic photo browser',email:'photo-browser@example.test',emailVerified:true},{method:'oauth',oauth:{providerId:'google'}});
    await ctx.internalAdapter.createAccount({userId:user.id,providerId:'google',accountId:'synthetic-photo-browser'});
    const session=await ctx.internalAdapter.createSession(user.id,false);assert(session);
    const value=encodeURIComponent(session.token+'.'+await makeSignature(session.token,process.env.RAS003_TEST_SECRET!));
    assert.equal((await authAccess(pool,auth).resolve(new Headers({cookie:ctx.authCookies.sessionToken.name+'='+value}))).state,'active');
    for(const device of ['desktop','mobile'] as const){
      await t.test(device,async()=>{
        const context=await browser.newContext({locale:'es-ES',viewport:device==='desktop'?{width:1280,height:720}:{width:360,height:800}});
        const guest=await browser.newContext({locale:'es-ES',viewport:device==='desktop'?{width:1280,height:720}:{width:360,height:800}});
        const errors:string[]=[],responses:{status:number;body:string}[]=[];
        try{
          await context.addCookies([{name:ctx.authCookies.sessionToken.name,value,url:base}]);
          let failOnce=device==='desktop';
          await context.route(base+'/**',async route=>{
            const req=route.request();
            if(req.method()==='POST'){
              if(failOnce&&new URL(req.url()).pathname==='/api/cases'){
                failOnce=false;return route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({fields:{photo:'Fallo sintético de almacenamiento. Vuelve a intentarlo.'}})});
              }
              // El transporte usa puerto aleatorio; la app conserva su origen can?nico.
              const response=await route.fetch({headers:{...req.headers(),origin:'http://localhost:3000'},postData:req.postDataBuffer()??undefined});
              return route.fulfill({response});
            }
            return route.continue();
          });
          const page=await context.newPage(),publicPage=await guest.newPage();page.on('response',response=>{if(response.request().method()==='POST'&&new URL(response.url()).pathname==='/api/cases')void response.text().then(body=>responses.push({status:response.status(),body})).catch(()=>{});});page.on('pageerror',e=>errors.push(e.message));publicPage.on('pageerror',e=>errors.push(e.message));
          for(const orientation of ['vertical','horizontal'] as const){
            const finding=orientation==='horizontal';
            await page.goto(base+(finding?'/hallazgos/nuevo':'/perdidas/nueva'));await page.getByLabel('Especie',{exact:true}).waitFor();
            await page.getByLabel('Especie',{exact:true}).fill('Gato');await page.getByLabel('Descripción',{exact:true}).fill('Caso sintético con fotografía '+device+' '+orientation);
            await page.getByLabel('Latitud',{exact:true}).fill(finding?'41.39':'41.38');await page.getByLabel('Longitud',{exact:true}).fill(finding?'2.19':'2.18');
            const [width,height]=orientation==='vertical'?[800,1200]:[1200,800];
            // Fixture de imagen con marcas de orientación, sin foto ni datos de personas.
            const svg=Buffer.from(`<svg width="${width}" height="${height}"><rect width="100%" height="100%" fill="#d7e6dd"/><rect x="${width*.12}" y="${height*.12}" width="${width*.76}" height="${height*.76}" rx="32" fill="#315d47"/><circle cx="${width*.5}" cy="${height*.4}" r="${width*.16}" fill="#f7f9f8"/><text x="50%" y="70%" text-anchor="middle" font-size="44" fill="white">${orientation}</text></svg>`);
            const image=await sharp(svg).jpeg().toBuffer();
            const mimeType=orientation==='vertical'?'':'application/octet-stream';
            const file={name:'fixture-'+orientation+'.jpg',mimeType:mimeType||'image/jpeg',buffer:image};
            const input=page.getByLabel('Fotografía del animal',{exact:true});
            const select=async()=>{
              await input.setInputFiles(file);
              // Playwright puede inferir JPEG: crear un File realmente sin MIME.
              if(mimeType==='')await input.evaluate((element:HTMLInputElement)=>{
                const original=element.files![0],transfer=new DataTransfer();transfer.items.add(new File([original],original.name,{type:''}));element.files=transfer.files;
                element.dispatchEvent(new Event('input',{bubbles:true}));element.dispatchEvent(new Event('change',{bubbles:true}));
              });
              assert.equal(await input.evaluate((element:HTMLInputElement)=>element.files![0].type),mimeType);
            };
            await select();
            const preview=page.getByAltText('Vista previa de la fotografía seleccionada');
            await preview.evaluate(async(img:HTMLImageElement)=>{await img.decode();});
            if(orientation==='vertical'){
              await page.getByRole('button',{name:'Retirar fotografía',exact:true}).click();assert.equal(await preview.count(),0);
              assert.equal(await input.evaluate((el:HTMLInputElement)=>el.files?.length),0);
              assert.equal(await page.getByLabel('Especie',{exact:true}).inputValue(),'Gato');
              await select();await preview.evaluate(async(img:HTMLImageElement)=>{await img.decode();});
            }
            const aspect=await preview.evaluate((img:HTMLImageElement)=>{const rect=img.getBoundingClientRect();return {ratio:rect.width/rect.height,natural:img.naturalWidth/img.naturalHeight};});assert(Math.abs(aspect.ratio-aspect.natural)<0.01);
            await page.locator('.map-canvas[data-map-ready="true"]').waitFor();
            await page.getByText('La zona verde es la que se',{exact:false}).waitFor();
            await page.screenshot({path:path.join(evidence,device+'-'+orientation+'-form.png'),fullPage:true});
            await page.getByRole('button',{name:finding?'Publicar hallazgo':'Publicar pérdida',exact:true}).click();
            if(device==='desktop'&&orientation==='vertical'){
              await page.locator('#photo-error').filter({hasText:'Fallo sintético'}).waitFor();
              assert.equal(await page.getByLabel('Descripción',{exact:true}).inputValue(),'Caso sintético con fotografía '+device+' '+orientation);
              assert.equal(await page.getByLabel('Latitud',{exact:true}).inputValue(),'41.38');assert.equal(await input.evaluate((el:HTMLInputElement)=>el.files?.length),1);
              assert.equal(await page.locator('.error-summary').evaluate(el=>el===document.activeElement),true);
              await page.getByRole('button',{name:finding?'Publicar hallazgo':'Publicar pérdida',exact:true}).click();
            }
            try{await page.waitForURL('**/avisos/**',{timeout:15000});}catch{throw new Error(JSON.stringify({phase:'publication',responses,errors,visible:(await page.locator('.error-summary').allTextContents())}));}const href=new URL(page.url()).pathname;
            await publicPage.goto(base+href);await publicPage.getByRole('heading',{name:(finding?'Hallazgo':'Pérdida')+' · Gato',exact:true}).waitFor();
            assert.equal((await (await publicPage.request.get(base+'/api/cases/'+href.split('/').at(-1))).json()).case_kind,finding?'finding':'loss');
            if(finding){assert.equal((await publicPage.request.get(base+'/api/losses/'+href.split('/').at(-1)+'/image')).status(),404);}
            const photo=publicPage.getByAltText('Fotografía del animal del aviso: Gato');
            await photo.evaluate(async(img:HTMLImageElement)=>{await img.decode();});
            const detail=await photo.evaluate((img:HTMLImageElement)=>{const rect=img.getBoundingClientRect();return {ratio:rect.width/rect.height,natural:img.naturalWidth/img.naturalHeight,width:rect.width,height:rect.height};});
            assert(Math.abs(detail.ratio-detail.natural)<0.01);assert(detail.width>100&&detail.height>100);
            assert.equal(await publicPage.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
            await publicPage.locator('.map-canvas[data-map-ready="true"]').waitFor();
            await publicPage.screenshot({path:path.join(evidence,device+'-'+orientation+'-detail.png'),fullPage:true});
            await publicPage.reload();await photo.evaluate(async(img:HTMLImageElement)=>{await img.decode();});
          }
          await page.goto(base+'/hallazgos/nuevo');await page.getByLabel('Especie',{exact:true}).waitFor();
          await page.getByText('Si solo lo has visto,', {exact:false}).waitFor();
          await page.getByRole('button',{name:'Publicar hallazgo',exact:true}).click();await page.getByRole('heading',{name:'No se ha confirmado la publicación'}).waitFor();
          await page.getByLabel('Especie',{exact:true}).fill('Perro');await page.getByLabel('Descripción',{exact:true}).fill('Hallazgo sintético sin fotografía '+device);
          await page.getByLabel('Latitud',{exact:true}).fill('41.380012345');await page.getByLabel('Longitud',{exact:true}).fill('2.180012345');
          await page.locator('.map-canvas[data-map-ready="true"]').waitFor();
          await page.getByText('La zona verde es la que se',{exact:false}).waitFor();
          assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
          await page.screenshot({path:path.join(evidence,device+'-finding-no-photo-form.png'),fullPage:true});
          await page.getByRole('button',{name:'Publicar hallazgo',exact:true}).focus();await page.keyboard.press('Enter');await page.waitForURL('**/avisos/**');
          await page.getByRole('heading',{name:'Hallazgo · Perro',exact:true}).waitFor();assert.equal(await page.locator('.loss-photo').count(),0);
          await publicPage.goto(page.url());assert(!(await publicPage.content()).includes('2.180012345'));assert(!(await publicPage.content()).includes('41.380012345'));
          await publicPage.goto(base);await publicPage.getByRole('heading',{name:'Pérdidas y hallazgos',exact:true}).waitFor();
          await publicPage.getByRole('link',{name:'Hallazgo · Perro',exact:true}).first().waitFor();await publicPage.getByRole('link',{name:'Pérdida · Gato',exact:true}).first().waitFor();
          await publicPage.getByLabel('Tipos de caso').waitFor();
          await publicPage.waitForFunction(()=>{
            const box=document.querySelector('.map-canvas'),canvas=box?.querySelector('canvas');
            return !!box&&!!canvas&&Math.abs(canvas.getBoundingClientRect().width-box.clientWidth)<2;
          });
          await publicPage.locator('.map-canvas[data-map-ready="true"]').waitFor();
          assert(await publicPage.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
          await publicPage.screenshot({path:path.join(evidence,device+'-mixed-list-map.png'),fullPage:true});
          assert.deepEqual(errors,[]);
        }finally{await context.close();await guest.close();}
      });
    }
    console.log('PHOTO_VISUAL_EVIDENCE',evidence);
  }finally{await browser.close();await pool.end();}
});
