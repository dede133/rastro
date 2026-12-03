import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseQuery,NoticeValidationError } from '../src/server/notices/validation.ts';
const query=(text:string)=>parseQuery(new URL('http://localhost/?'+text),true);

test('RF10: tipos, especie libre completa y compatibilidad del contrato de pérdidas',()=>{
  for(const kind of ['loss','finding','sighting'])assert.equal(query('kind='+kind).filters?.kind,kind);
  assert.equal(query('species=%20pErRo%20').filters?.species,'pErRo');
  assert.deepEqual(parseQuery(new URL('http://localhost/?page=2')),{page:2});
  for(const text of ['kind=loss','species=Perro','from=2026-01-01T00:00&to=2026-01-02T00:00'])assert.throws(()=>parseQuery(new URL('http://localhost/?'+text)),NoticeValidationError);
  for(const text of ['kind=unknown','kind=loss&kind=finding','species=','species='+('a'.repeat(81)),'state=closed','species=Perro&species=Gato'])assert.throws(()=>query(text),NoticeValidationError);
});
test('RF10: intervalo inclusivo, extremos iguales y resolución explícita de cambios horarios',()=>{
  const point=query('from=2026-11-20T12:00&to=2026-11-20T12:00').filters!.interval!;
  assert.equal(point.start,point.end);assert.equal(point.start,'2026-11-20T11:00:00Z');
  const repeated=query('from=2026-10-25T02:30&to=2026-10-25T02:30&fromOffset=%2B02:00&toOffset=%2B01:00').filters!.interval!;
  assert.equal(Date.parse(repeated.end)-Date.parse(repeated.start),3600000);
  const spring=query('from=2026-03-29T00:00&to=2026-03-30T00:00').filters!.interval!;
  const autumn=query('from=2026-10-25T00:00&to=2026-10-26T00:00').filters!.interval!;
  assert.equal(Date.parse(spring.end)-Date.parse(spring.start),23*3600000);assert.equal(Date.parse(autumn.end)-Date.parse(autumn.start),25*3600000);
  for(const text of ['from=2026-03-29T02:30&to=2026-03-29T04:00','from=2026-10-25T02:30&to=2026-10-25T04:00','from=2026-01-02T00:00&to=2026-01-01T00:00','from=2026-01-01T00:00','to=2026-01-01T00:00','zone=Europe/Madrid','fromOffset=%2B01:00','from=2026-01-01T00:00&to=2026-01-02T00:00&zone=invalid'])assert.throws(()=>query(text),NoticeValidationError);
});
test('RF09/RF10: combinación con radio, sin introducir límites espaciales adicionales',()=>{
  const result=query('kind=sighting&species=Gato&from=2026-11-20T00:00&to=2026-11-21T00:00&longitude=2&latitude=41&radius=1000000&page=3');
  assert.equal(result.page,3);assert.equal(result.radius,1000000);assert.equal(result.filters?.kind,'sighting');assert.equal(result.filters?.species,'Gato');assert(result.filters?.interval);
  for(const text of ['longitude=2&radius=1','longitude=2&latitude=41&radius=0','longitude=2&latitude=41&radius=Infinity'])assert.throws(()=>query(text),NoticeValidationError);
});
