import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseCase,parseLoss,parseQuery,parseSighting,NoticeValidationError } from '../src/server/notices/validation.ts';
import { createNoticeLimits,LimitError } from '../src/server/notices/limits.ts';
import { mapConfig } from '../src/server/maps.ts';
import { mapFailureMessage } from '../src/shared/maps.ts';

const draft={species:'Perro',description:'Descripción sintética',position:{longitude:2.18,latitude:41.38},event:{kind:'unknown'}};
test('validación conserva desconocido y rechaza campos de autoría/posición/tiempo ajenos al contrato',()=>{
  assert.deepEqual(parseLoss(draft).event,{kind:'unknown'});
  for(const value of [{...draft,authorId:'forged'},{...draft,description:''},{...draft,position:{longitude:181,latitude:41}},
    {...draft,event:{kind:'exact',at:{local:'2026-03-29T02:30'}}},{...draft,event:{kind:'unknown',day:'2026-11-20'}}])assert.throws(()=>parseLoss(value),NoticeValidationError);
  const exact={...draft,event:{kind:'exact',at:{local:'2026-10-25T02:30',offset:'+01:00'}}};
  assert.deepEqual(parseLoss(exact).event,exact.event);
  assert.equal(parseQuery(new URL('http://localhost/?longitude=2&latitude=41&radius=0.1')).radius,0.1);
  for(const query of ['radius=0','longitude=2&latitude=41&radius=-1','longitude=2&latitude=41&radius=Infinity','page=1.5','authorId=forged'])assert.throws(()=>parseQuery(new URL('http://localhost/?'+query)),NoticeValidationError);
});
test('límites por cuenta y acción: ráfaga y recuperación sin esperar; no confía en IP del cliente',()=>{
  let now=0;const limit=createNoticeLimits({RASTRO_PUBLISH_LIMIT:'2',RASTRO_RATE_WINDOW_SECONDS:'3'},()=>now);
  limit('publish','a');limit('publish','a');assert.throws(()=>limit('publish','a'),LimitError);
  limit('publish','b');limit('preview','a');now=3000;assert.doesNotThrow(()=>limit('publish','a'));
});
test('MapTiler: configuración web explícita, acceso directo y errores sin datos del proveedor',()=>{
  assert.deepEqual(mapConfig({}),{configured:false});assert.deepEqual(mapConfig({MAPTILER_API_KEY:'  '}),{configured:false});
  const key='synthetic-map-secret';
  const config=mapConfig({MAPTILER_API_KEY:' '+key+' ',GOOGLE_CLIENT_SECRET:'private-google',POSTGRES_PASSWORD:'private-db'});assert(config.configured);
  assert.deepEqual(Object.keys(config).sort(),['configured','styleUrl']);
  const url=new URL(config.styleUrl);assert.equal(url.origin,'https://api.maptiler.com');assert.equal(url.pathname,'/maps/streets-v4/style.json');assert.equal(url.searchParams.get('key'),key);
  assert(!JSON.stringify(config).includes('private-'));
  for(const status of [401,403,404,429,500,undefined]) {const message=mapFailureMessage(status);assert(!message.includes(key));assert(!message.includes('http'));}
  assert.match(mapFailureMessage(403),/orígenes/);assert.match(mapFailureMessage(429),/límite/);
});

test('casos: tipo explícito, hallazgo sin custodia y pérdidas antiguas sin ampliación de contrato',()=>{
  for(const kind of ['loss','finding'])assert.equal(parseCase({...draft,kind}).kind,kind);
  for(const kind of [undefined,'sighting','',null])assert.throws(()=>parseCase({...draft,kind}),NoticeValidationError);
  for(const extra of [{authorId:'forged'},{state:'closed'},{custody:true}])assert.throws(()=>parseCase({...draft,kind:'finding',...extra}),NoticeValidationError);
  assert.throws(()=>parseLoss({...draft,kind:'finding'}),NoticeValidationError);
});

test('RF06: avistamiento independiente o con un solo caso; validación y contratos separados',()=>{
  const caseId='00000000-0000-4000-8000-000000000001';
  assert.deepEqual(parseSighting({...draft,kind:'sighting'}),{...draft,kind:'sighting'});
  assert.equal(parseSighting({...draft,kind:'sighting',caseId}).caseId,caseId);
  for(const extra of [{caseId:null},{caseId:'invalid'},{caseIds:[caseId]},{state:'active'},{authorId:caseId},{kind:'loss'}])
    assert.throws(()=>parseSighting({...draft,kind:'sighting',...extra}),NoticeValidationError);
  for(const event of [{kind:'unknown'},{kind:'approximate',day:'2026-10-25'},{kind:'exact',at:{local:'2026-10-25T02:30',offset:'+01:00'}}])
    assert.deepEqual(parseSighting({...draft,kind:'sighting',event}).event,event);
});
