import { createTestAccount } from './helpers/accounts.ts';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { request } from 'node:http';
import { setTimeout as wait } from 'node:timers/promises';
import { Pool } from 'pg';
import { migrate } from '../src/server/model/migrate.ts';
import { lossStore } from '../src/server/model/losses.ts';

if(!/^rastro-ras004-test-[a-f0-9]{12}$/.test(process.env.RAS002_TEST_PROJECT??'')||process.env.PGHOST!=='db'||process.env.PGDATABASE!=='rastro_ras002_test')throw new Error('Contenedor/base aislados obligatorios.');
const pool=new Pool({password:process.env.POSTGRES_PASSWORD});
function get(path:string,source:string,headers:Record<string,string>={},method='GET') {
  return new Promise<{status:number;retry:string|undefined;body:string;type:string|undefined}>( (resolve,reject)=>{
    const req=request({hostname:'127.0.0.1',port:3000,localAddress:source,path,method,headers:{host:'localhost:3000',origin:'http://localhost:3000',...headers}},res=>{
      let body='';res.setEncoding('utf8');res.on('data',chunk=>body+=chunk);res.on('end',()=>resolve({status:res.statusCode!,retry:res.headers['retry-after'],body,type:res.headers['content-type']}));
    });req.on('error',reject);req.setTimeout(10000,()=>req.destroy(new Error('Tiempo agotado en la solicitud aislada.')));req.end();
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
    assert.equal((await get('/avistamientos/nuevo?caso='+id,'127.0.0.102')).status,200);
    assert.equal((await get('/avistamientos/nuevo?caso='+id+'&_rsc=','127.0.0.103',{rsc:'1'})).status,200);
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
    await t.test('formulario HTML/RSC: acceso normal y presupuesto compartido en ambas direcciones',async()=>{
      const html=await get('/avistamientos/nuevo?caso='+id,'127.0.0.41');assert.equal(html.status,200);assert.match(html.body,/Publicar un avistamiento/);
      const rsc=await get('/avistamientos/nuevo?caso='+id+'&_rsc=','127.0.0.41',{rsc:'1'});assert.equal(rsc.status,200);assert.match(rsc.type??'',/^text\/x-component/);assert.match(rsc.body,/Publicar un avistamiento/);
      assert.equal((await get('/api/cases','127.0.0.41')).status,429);
      assert.equal((await get('/api/losses','127.0.0.42')).status,200);
      assert.equal((await get('/api/cases','127.0.0.42')).status,200);
      for(const rsc of [false,true]){
        const blocked=await get('/avistamientos/nuevo?caso='+randomUUID()+'&_rsc='+randomUUID(),'127.0.0.42',{
          ...(rsc?{rsc:'1'}:{}),'x-forwarded-for':'127.0.0.43','x-real-ip':'127.0.0.43',forwarded:'for=127.0.0.43',
        });
        assert.equal(blocked.status,429);assert(Number(blocked.retry)>0);assert.match(blocked.body,/demasiadas consultas/);assert(!blocked.body.includes('Publicar un avistamiento'));
      }
      assert.equal((await get('/avistamientos/nuevo?caso='+id,'127.0.0.43')).status,200);
    });
    await t.test('rechazo previo a Next/SQL: HTML y RSC limitados no llegan a la tabla bloqueada',async()=>{
      assert.equal((await get('/api/losses','127.0.0.51')).status,200);
      assert.equal((await get('/api/cases','127.0.0.51')).status,200);
      const client=await pool.connect();
      let control:ReturnType<typeof get>|undefined;
      try{
        await client.query('BEGIN');await client.query('LOCK TABLE notice IN ACCESS EXCLUSIVE MODE');
        const waiting=async()=>Number((await pool.query("SELECT count(*) FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock' AND query LIKE $1",['%FROM notice n%'])).rows[0].count);
        // Control positivo: esta misma página sí consulta SQL al superar el gate.
        control=get('/avistamientos/nuevo?caso='+id,'127.0.0.52');
        const checkedControl=control.then(response=>({response}),error=>({error}));
        const deadline=Date.now()+5000;
        while(await waiting()===0 && Date.now()<deadline)await wait(20);
        assert.equal(await waiting(),1,'El control permitido debe estar esperando la tabla.');
        for(const rsc of [false,true]){
          const blocked=await get('/avistamientos/nuevo?caso='+randomUUID()+'&_rsc='+randomUUID(),'127.0.0.51',rsc?{rsc:'1'}:{});
          assert.equal(blocked.status,429);assert(blocked.retry);
          assert.equal(await waiting(),1,'Una petición limitada no debe añadir una consulta a notice.');
        }
        await client.query('ROLLBACK');
        const result=await checkedControl;if('error' in result)throw result.error;assert.equal(result.response.status,200);
      }finally{await client.query('ROLLBACK');client.release();await control?.catch(()=>{});}
      assert.equal((await pool.query('SELECT count(*)::int n FROM notice')).rows[0].n,before);
    });
  }finally{await pool.end();}
});
