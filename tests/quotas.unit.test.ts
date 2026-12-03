import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createServer,request } from 'node:http';
import { once } from 'node:events';
import { createNoticeLimits } from '../src/server/notices/limits.ts';
import { peerOrigin,publicRequestGate } from '../src/server/notices/public-limit.ts';

test('origen de conexión: IPv4/IPv6, normalización de IPv4 mapeada y ausencia inválida',()=>{
  assert.equal(peerOrigin('::ffff:127.0.0.1'),peerOrigin('127.0.0.1'));
  assert.equal(peerOrigin('2001:db8::1'),'2001:db8::1');
  assert.equal(peerOrigin(undefined),null);assert.equal(peerOrigin('client.invalid'),null);
});
test('entrada HTTP: 429 real, sin confiar en cabeceras, y recuperación exacta de ventana',async()=>{
  let now=0;
  const gate=publicRequestGate(createNoticeLimits({RASTRO_PUBLIC_LIMIT:'1',RASTRO_RATE_WINDOW_SECONDS:'3'},()=>now));
  const server=createServer((req,res)=>{if(gate(req,res)){res.writeHead(200);res.end('fixture');}});
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const address=server.address();assert(address&&typeof address!=='string');
  const get=(path:string,method='GET')=>new Promise<{status:number;retry:string|undefined;body:string}>(resolve=>{
    const req=request({hostname:'127.0.0.1',port:address.port,path,method,headers:{origin:'https://different.example','x-forwarded-for':'203.0.113.42',forwarded:'for=203.0.113.43','x-real-ip':'203.0.113.44'}},res=>{
      let body='';res.setEncoding('utf8');res.on('data',chunk=>body+=chunk);res.on('end',()=>resolve({status:res.statusCode!,retry:res.headers['retry-after'],body}));
    });req.end();
  });
  try {
    assert.equal((await get('/api/losses')).status,200);
    assert.equal((await get('/api/cases')).status,429);
    assert.equal((await get('/api/cases/fixture/image','HEAD')).status,429);
    const blocked=await get('/avisos/fixture');assert.equal(blocked.status,429);assert.equal(blocked.retry,'3');assert.match(blocked.body,/Espera 3 segundos/);
    assert.equal((await get('/%61visos/fixture')).status,429);
    assert.equal((await get('/avisos/fixture','POST')).status,429);
    const head=await get('/avisos/fixture','HEAD');assert.equal(head.status,429);assert.equal(head.body,'');
    assert.equal((await get('/api/losses','POST')).status,200); // Cuota privada por cuenta en la ruta.
    now=2999;assert.equal((await get('/api/losses')).status,429);
    now=3000;assert.equal((await get('/avisos/fixture')).status,200);
  }finally{server.close();await once(server,'close');}
});

test('formulario de avistamiento: HTML/RSC comparten cuota por socket y se rechazan antes del render',async()=>{
  let now=0,renders=0;
  const gate=publicRequestGate(createNoticeLimits({RASTRO_PUBLIC_LIMIT:'2',RASTRO_RATE_WINDOW_SECONDS:'3'},()=>now));
  const server=createServer((req,res)=>{if(gate(req,res)){renders++;res.end('render sintético');}});
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const address=server.address();assert(address&&typeof address!=='string');
  const get=(path:string,rsc=false)=>new Promise<{status:number;retry:string|undefined;body:string}>((resolve,reject)=>{
    const req=request({hostname:'127.0.0.1',port:address.port,path,headers:{...(rsc?{rsc:'1'}:{}),'x-forwarded-for':'203.0.113.42','x-real-ip':'203.0.113.43',forwarded:'for=203.0.113.44'}},res=>{
      let body='';res.setEncoding('utf8');res.on('data',chunk=>body+=chunk);res.on('end',()=>resolve({status:res.statusCode!,retry:res.headers['retry-after'],body}));
    });req.on('error',reject);req.end();
  });
  try{
    assert.equal((await get('/avistamientos/nuevo?caso=primero')).status,200);
    assert.equal((await get('/api/cases')).status,200);
    for(const [path,rsc] of [['/avistamientos/nuevo?caso=otro',false],['/avistamientos/nuevo?caso=tercero&_rsc=distinto',true],['/%61vistamientos//nuevo/?caso=cuarto',true]] as const){
      const blocked=await get(path,rsc);assert.equal(blocked.status,429);assert.equal(blocked.retry,'3');assert.match(blocked.body,/demasiadas consultas/);
    }
    assert.equal(renders,2,'Ningún rechazo debe llegar al render/consulta posterior al gate.');
    assert.equal((await get('/avistamientos/fixture/editar?_rsc=otro',true)).status,429);
    now=3000;
    assert.equal((await get('/avistamientos/nuevo?caso=quinto&_rsc=nuevo',true)).status,200);
    assert.equal((await get('/avisos/fixture')).status,200);
    assert.equal((await get('/api/losses')).status,429);
    assert.equal(renders,4);
  }finally{server.close();await once(server,'close');}
});
