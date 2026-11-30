import assert from 'node:assert/strict';
import { test } from 'node:test';
import { normalizeEvent, type EventInput } from '../src/server/model/time.ts';

test('desconocido conserva fechas nulas, zona propia y no acepta fechas encubiertas', () => {
  const value = normalizeEvent({ kind: 'unknown' });
  assert.equal(value.eventStart, null); assert.equal(value.eventEnd, null);
  assert.equal(value.eventZone, 'Europe/Madrid');
  assert.throws(() => normalizeEvent({ kind: 'unknown', day: '2026-11-20' } as unknown as EventInput));
});
test('exacto es un instante; conserva la precisión original de minutos/segundos', () => {
  const value = normalizeEvent({ kind: 'exact', at: { local: '2026-11-20T12:00' } });
  assert.equal(value.eventStart, '2026-11-20T11:00:00Z');
  assert.equal(value.eventStart, value.eventEnd); assert.equal(value.eventEndInclusive, true);
  assert.deepEqual(value.eventSource, { kind: 'exact', zone: 'Europe/Madrid', at: { local: '2026-11-20T12:00' } });
  assert.equal(normalizeEvent({ kind: 'exact', at: { local: '2026-11-20T12:00:01.123' } }).eventStart, '2026-11-20T11:00:01.123Z');
});
test('día local completo: 24, 23 y 25 horas, sin crear una hora observada', () => {
  for (const [day, hours] of [['2026-11-20',24], ['2026-03-29',23], ['2026-10-25',25]] as const) {
    const value = normalizeEvent({ kind: 'approximate', day });
    assert.equal((Date.parse(value.eventEnd!) - Date.parse(value.eventStart!)) / 3600000, hours);
    assert.equal(value.eventEndInclusive, false);
    assert.deepEqual(value.eventSource, { kind: 'approximate', day, zone: 'Europe/Madrid' });
  }
});
test('intervalo aproximado cerrado, precisión y zona separadas', () => {
  const value = normalizeEvent({ kind: 'approximate', start: { local:'2026-11-20T11:00' }, end: { local:'2026-11-20T13:00:30' } });
  assert.equal(value.eventStart,'2026-11-20T10:00:00Z'); assert.equal(value.eventEnd,'2026-11-20T12:00:30Z');
  assert.equal(value.eventEndInclusive,true);
});

test('segundos 60 y superiores se rechazan en exacto y en ambos extremos antes de Temporal', () => {
  for (const seconds of ['60','61','99']) {
    const local = `2026-11-20T12:00:${seconds}`;
    for (const event of [
      {kind:'exact',at:{local}},
      {kind:'approximate',start:{local},end:{local:'2026-11-20T13:00:00'}},
      {kind:'approximate',start:{local:'2026-11-20T11:00:00'},end:{local}},
    ] as const) assert.throws(() => normalizeEvent(event), {message:'Segundos fuera de 00–59.'});
  }
});

test('segundos 00 y 59 mantienen el instante y la precisión, también en intervalos', () => {
  for (const seconds of ['00','59']) {
    const local = `2026-11-20T12:00:${seconds}`;
    const exact = normalizeEvent({kind:'exact',at:{local}});
    assert.equal(exact.eventStart,`2026-11-20T11:00:${seconds}Z`);
    assert.deepEqual(exact.eventSource,{kind:'exact',at:{local},zone:'Europe/Madrid'});
    const range = normalizeEvent({kind:'approximate',start:{local},end:{local:`2026-11-20T13:00:${seconds}`}});
    assert.equal(range.eventStart,`2026-11-20T11:00:${seconds}Z`);
    assert.equal(range.eventEnd,`2026-11-20T12:00:${seconds}Z`);
    assert.equal(range.eventEndInclusive,true);
  }
});
test('rechaza fechas, intervalos, zonas, horas inexistentes y ambiguas; acepta offset explícito válido', () => {
  const invalid: EventInput[] = [
    {kind:'approximate', day:'2026-02-30'}, {kind:'approximate', day:'2026-1-1'},
    {kind:'unknown',zone:'Europe/Falsa'}, {kind:'unknown',zone:'+01:00'},
    {kind:'exact',at:{local:'2026-03-29T02:30'}}, {kind:'exact',at:{local:'2026-10-25T02:30'}},
    {kind:'exact',at:{local:'2026-03-29T02:30',offset:'+01:00'}},
    {kind:'exact',at:{local:'2026-11-20T12:00',offset:'+02:00'}},
    {kind:'exact',at:{local:'2026-11-20T25:00'}},
    {kind:'approximate',start:{local:'2026-11-20T12:00'},end:{local:'2026-11-20T12:00'}},
    {kind:'approximate',start:{local:'2026-11-20T13:00'},end:{local:'2026-11-20T12:00'}},
  ];
  for (const value of invalid) assert.throws(() => normalizeEvent(value), JSON.stringify(value));
  const summer = normalizeEvent({kind:'exact',at:{local:'2026-10-25T02:30',offset:'+02:00'}});
  const winter = normalizeEvent({kind:'exact',at:{local:'2026-10-25T02:30',offset:'+01:00'}});
  assert.equal(Date.parse(winter.eventStart!) - Date.parse(summer.eventStart!),3600000);
});

test('intervalos aproximados durante el retroceso DST se ordenan por instantes UTC aunque las horas locales indiquen lo contrario', () => {
  const input: EventInput = {
    kind: 'approximate',
    zone: 'Europe/Madrid',
    start: { local: '2026-10-25T02:45', offset: '+02:00' },
    end: { local: '2026-10-25T02:15', offset: '+01:00' },
  };
  const value = normalizeEvent(input);
  assert.equal(value.eventStart, '2026-10-25T00:45:00Z');
  assert.equal(value.eventEnd, '2026-10-25T01:15:00Z');
  assert.equal((Date.parse(value.eventEnd!) - Date.parse(value.eventStart!)) / 60000, 30);
  assert.equal(value.eventEndInclusive, true);
  assert.equal(value.eventKind, 'approximate');
  assert.equal(value.eventZone, 'Europe/Madrid');
  assert.deepEqual(value.eventSource, input);
  assert.throws(() => normalizeEvent({
    kind: 'approximate',
    zone: 'Europe/Madrid',
    start: { local: '2026-10-25T02:15', offset: '+01:00' },
    end: { local: '2026-10-25T02:45', offset: '+02:00' },
  }), { message: 'Intervalo inválido.' });
});
