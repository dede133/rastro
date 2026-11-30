import 'server-only';
import { Temporal } from '@js-temporal/polyfill';

export const PILOT_TIME_ZONE = 'Europe/Madrid';
type LocalInstant = { local: string; offset?: string };
export type EventInput =
  | { kind: 'unknown'; zone?: string }
  | { kind: 'exact'; zone?: string; at: LocalInstant }
  | { kind: 'approximate'; zone?: string; day: string }
  | { kind: 'approximate'; zone?: string; start: LocalInstant; end: LocalInstant };

function localInstant(value: LocalInstant, zone: string) {
  // La cadena original conserva minutos/segundos/fracción, sin completar precisión.
  if (!value || Object.keys(value).some(k => !['local', 'offset'].includes(k)) || typeof value.local !== 'string'
    || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?$/.test(value.local)) throw new Error('Momento local inválido.');
  // Temporal admite :60 y lo normaliza a :59; el contrato de Rastro exige 00–59.
  const seconds = value.local.slice(17, 19);
  if (seconds && !/^[0-5]\d$/.test(seconds)) throw new Error('Segundos fuera de 00–59.');
  if (value.offset !== undefined && (typeof value.offset !== 'string' || !/^[+-]\d{2}:\d{2}$/.test(value.offset))) throw new Error('Desplazamiento inválido.');
  return Temporal.ZonedDateTime.from(`${value.local}${value.offset ?? ''}[${zone}]`, {
    disambiguation: 'reject', offset: 'reject', overflow: 'reject',
  }).toInstant().toString();
}

export function normalizeEvent(input: EventInput) {
  if (!input || typeof input !== 'object') throw new Error('Momento inválido.');
  const keys = input.kind === 'unknown' ? ['kind', 'zone'] : input.kind === 'exact' ? ['kind', 'zone', 'at']
    : 'day' in input ? ['kind', 'zone', 'day'] : ['kind', 'zone', 'start', 'end'];
  if (Object.keys(input).some(k => !keys.includes(k))) throw new Error('Campos temporales incompatibles.');
  const zone = input.zone ?? PILOT_TIME_ZONE;
  if (typeof zone !== 'string' || !zone.includes('/') || /[\[\]]/.test(zone)) throw new Error('Zona IANA inválida.');
  Temporal.Now.instant().toZonedDateTimeISO(zone); // También validar para desconocido.
  const source: EventInput = JSON.parse(JSON.stringify({ ...input, zone }));
  if (input.kind === 'unknown') return { eventKind: input.kind, eventStart: null, eventEnd: null, eventEndInclusive: false, eventZone: zone, eventSource: source };
  if (input.kind === 'exact') {
    const at = localInstant(input.at, zone);
    return { eventKind: input.kind, eventStart: at, eventEnd: at, eventEndInclusive: true, eventZone: zone, eventSource: source };
  }
  if (input.kind !== 'approximate') throw new Error('Tipo temporal inválido.');
  if ('day' in input) {
    if (typeof input.day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(input.day)) throw new Error('Día inválido.');
    const day = Temporal.PlainDate.from(input.day, { overflow: 'reject' });
    return { eventKind: input.kind, eventStart: day.toZonedDateTime(zone).toInstant().toString(),
      eventEnd: day.add({ days: 1 }).toZonedDateTime(zone).toInstant().toString(),
      eventEndInclusive: false, eventZone: zone, eventSource: source };
  }
  const start = localInstant(input.start, zone), end = localInstant(input.end, zone);
  if (Temporal.Instant.compare(start, end) >= 0) throw new Error('Intervalo inválido.');
  return { eventKind: input.kind, eventStart: start, eventEnd: end, eventEndInclusive: true, eventZone: zone, eventSource: source };
}
