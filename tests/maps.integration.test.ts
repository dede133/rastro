import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chromium } from 'playwright-core';

if(!/^rastro-ras004-test-[a-f0-9]{12}$/.test(process.env.RAS002_TEST_PROJECT??''))throw new Error('Entorno aislado obligatorio.');
const base=process.env.RAS003_HTTP_URL!;
if(!/^http:\/\/127\.0\.0\.1:\d+$/.test(base))throw new Error('Servidor HTTP aislado obligatorio.');

test('MapLibre y MapTiler: solicitudes directas, atribución y fallos controlados; proveedor sintético',async t=>{
  assert.deepEqual(await(await fetch(base+'/api/map-config')).json(),{configured:false});
  assert.equal((await fetch(base+'/api/map-tiles/maps/streets-v4/style.json')).status,404);
  const browser=await chromium.launch({headless:true,args:['--use-angle=swiftshader','--enable-unsafe-swiftshader']});
  try {
    const context=await browser.newContext({viewport:{width:360,height:800}}),page=await context.newPage();
    let status=200;
    const requests:{origin:string;path:string;cookie:boolean}[]=[];
    await context.route('**/api/losses',route=>route.fulfill({json:{items:[],page:1,hasMore:false}}));
    await context.route('**/api/map-config',route=>route.fulfill({json:{configured:true,styleUrl:'https://api.maptiler.com/maps/streets-v4/style.json?key=synthetic-web-key'}}));
    await context.route('https://api.maptiler.com/**',async route=>{
      const request=route.request(),url=new URL(request.url());
      requests.push({origin:request.headers().origin??'',path:url.pathname,cookie:!!request.headers().cookie});
      if(url.pathname.endsWith('/style.json'))return route.fulfill({status,json:status===200?{version:8,sources:{base:{type:'geojson',data:'https://api.maptiler.com/tiles/synthetic.geojson?key=synthetic-web-key',attribution:'© <a href="https://www.maptiler.com/">MapTiler</a> © <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'}},layers:[{id:'background',type:'background',paint:{'background-color':'#e8eee9'}},{id:'road',type:'line',source:'base',paint:{'line-color':'#777','line-width':3}}]}:{error:'synthetic-web-key must never appear in a user error'}});
      if(url.pathname.endsWith('.geojson'))return route.fulfill({json:{type:'FeatureCollection',features:[{type:'Feature',properties:{},geometry:{type:'LineString',coordinates:[[2.16,41.38],[2.19,41.39]]}}]}});
      if(url.pathname.endsWith('/logo.svg'))return route.fulfill({contentType:'image/svg+xml',body:'<svg xmlns="http://www.w3.org/2000/svg" width="100" height="30"><text y="20">MapTiler</text></svg>'});
      return route.abort();
    });
    const url=base.replace('127.0.0.1','localhost');
    await t.test('carga desde el navegador, conserva origen y muestra crédito/logo',async()=>{
      await page.goto(url);await page.locator('.map-canvas[data-map-ready="true"]').waitFor();
      assert(requests.some(request=>request.path.endsWith('/style.json')));
      assert(requests.some(request=>request.path.endsWith('.geojson')));
      assert(requests.filter(request=>request.path.endsWith('/style.json')).every(request=>request.origin===url));
      assert(requests.every(request=>!request.cookie));
      assert(await page.locator('.maplibregl-ctrl-attrib').getByRole('link',{name:'OpenStreetMap'}).isVisible());
      assert(await page.locator('.maptiler-logo').getByRole('img',{name:'MapTiler'}).isVisible());
      assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
      assert(!(await page.locator('body').innerText()).includes('synthetic-web-key'));
    });
    for(const [failure,message] of [[403,'MapTiler ha rechazado el acceso.'],[429,'Se ha alcanzado temporalmente el límite de MapTiler.']] as const) {
      await t.test('error '+failure+' comprensible sin reflejar claves ni URLs',async()=>{
        status=failure;await page.reload();await page.getByRole('status').filter({hasText:message}).waitFor();
        const text=await page.locator('body').innerText();assert(!text.includes('synthetic-web-key'));assert(!text.includes('style.json?'));
      });
    }
    await context.close();
  }finally{await browser.close();}
});
