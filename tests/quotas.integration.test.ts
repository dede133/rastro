import { createTestAccount } from './helpers/accounts.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { request } from 'node:http';
import { setTimeout as wait } from 'node:timers/promises';
import { Pool } from 'pg';
import { migrate } from '../src/server/model/migrate.ts';
import { lossStore } from '../src/server/model/losses.ts';

if(!/^rastro-ras004-test-[a-f0-9]{12}$/.test(process.env.RAS002_TEST_PROJECT??'')||process.env.PGHOST!=='db'||process.env.PGDATABASE!=='rastro_ras002_test')throw new Error('Contenedor/base aislados obligatorios.');
const pool=new Pool({password:process.env.POSTGRES_PASSWORD});
function get(path:string,source:string,headers:Record<string,string>={},method='GET') {
  return new Promise<{status:number;retry:string|undefined;body:string}>( (resolve,reject)=>{
    const req=request({hostname:'127.0.0.1',port:3000,localAddress:source,path,method,headers:{host:'localhost:3000',origin:'http://localhost:3000',...headers}},res=>{
      let body='';res.setEncoding('utf8');res.on('data',chunk=>body+=chunk);res.on('end',()=>resolve({status:res.statusCode!,retry:res.headers['retry-after'],body}));
    });req.on('error',reject);req.end();
  });
}
test('cuotas públicas en Next real: socket, ficha HTTP 429 y recuperación; datos sintéticos',async t=>{
  try {
    await migrate(pool);
    const store=lossStore(pool),author=await createTestAccount(pool,'Alias sintético cuotas');
    const id=await store.create(author,{species:'Perro',description:'Aviso sintético para cuotas',position:{longitude:2.18,latitude:41.38},event:{kind:'unknown'}});
    // Compilar en desarrollo desde otro origen antes de medir ventanas cortas.
    assert.equal((await get('/api/losses','127.0.0.100')).status,200);
    assert.equal((await get('/api/cases','127.0.0.101')).status,200);
    assert.equal((await get('/avisos/'+id,'127.0.0.100')).status,200);
    const before=(await pool.query('SELECT count(*)::int n FROM notice')).rows[0].n;
    await t.test('agotar A no bloquea B con el mismo HTTP Origin; cabeceras falsas no cambian A',async()=>{
      assert.equal((await get('/api/losses','127.0.0.21')).status,200);
      assert.equal((await get('/api/cases','127.0.0.21')).status,200);
      const blocked=await get('/api/losses','127.0.0.21',{origin:'https://another.example','x-forwarded-for':'127.0.0.22','x-real-ip':'127.0.0.22',forwarded:'for=127.0.0.22'});
      assert.equal(blocked.status,429);assert(Number(blocked.retry)>0);
      assert.equal((await get('/api/losses','127.0.0.22')).status,200);
    });
    let retry=0;
    await t.test('ficha limitada devuelve 429 y Retry-After reales, también HEAD y RSC',async()=>{
      assert.equal((await get('/api/losses','127.0.0.31')).status,200);
      assert.equal((await get('/api/losses','127.0.0.31')).status,200);
      const blocked=await get('/avisos/'+id,'127.0.0.31');assert.equal(blocked.status,429);retry=Number(blocked.retry);assert(retry>0&&retry<=3);assert.match(blocked.body,/demasiadas consultas/);assert(!blocked.body.includes('Aviso sintético para cuotas'));
      assert.equal((await get('/avisos/'+id+'?_rsc=synthetic','127.0.0.31',{rsc:'1'})).status,429);
      assert.equal((await get('/api/losses/'+id+'/image','127.0.0.31')).status,429);
      assert.equal((await get('/api/losses/'+id+'/image','127.0.0.31',{},'HEAD')).status,429);
      assert.equal((await get('/api/cases/'+id,'127.0.0.31')).status,429);
      assert.equal((await get('/api/cases/'+id+'/image','127.0.0.31',{},'HEAD')).status,429);
      const head=await get('/avisos/'+id,'127.0.0.31',{},'HEAD');assert.equal(head.status,429);assert(head.retry);assert.equal(head.body,'');
      assert.equal((await get('/avisos/'+id,'127.0.0.32')).status,200);
    });
    await t.test('tras la ventana se recupera la ficha y la API sin cambios de datos',async()=>{
      await wait(retry*1000+50);
      const recovered=await get('/avisos/'+id,'127.0.0.31');assert.equal(recovered.status,200);assert.equal(recovered.retry,undefined);assert(recovered.body.includes('Aviso sintético para cuotas'));
      assert.equal((await get('/api/losses','127.0.0.31')).status,200);
      assert.equal((await pool.query('SELECT count(*)::int n FROM notice')).rows[0].n,before);
    });
  }finally{await pool.end();}
});
