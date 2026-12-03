import 'server-only';
import { normalizeEvent } from './time.ts';
import type { NoticeKind } from '../../shared/cases.ts';

export type PublicSearchFilters = {
  kind?:NoticeKind;
  species?:string;
  interval?:{start:string;end:string};
};

export function searchInterval(from:string,to:string,zone?:string,fromOffset?:string,toOffset?:string) {
  const start=normalizeEvent({kind:'exact',zone,at:{local:from,...(fromOffset?{offset:fromOffset}:{})}}).eventStart!;
  const end=normalizeEvent({kind:'exact',zone,at:{local:to,...(toOffset?{offset:toOffset}:{})}}).eventEnd!;
  if(Date.parse(start)>Date.parse(end))throw new Error('Intervalo de búsqueda inválido.');
  return {start,end};
}

export function validateSearchFilters(filters:PublicSearchFilters) {
  if(filters.kind!==undefined&&!['loss','finding','sighting'].includes(filters.kind))throw new Error('Tipo de aviso inválido.');
  if(filters.species!==undefined&&(typeof filters.species!=='string'||!filters.species.trim()||filters.species.length>80))throw new Error('Especie inválida.');
  if(filters.interval&&(!Number.isFinite(Date.parse(filters.interval.start))||!Number.isFinite(Date.parse(filters.interval.end))||Date.parse(filters.interval.start)>Date.parse(filters.interval.end)))throw new Error('Intervalo de búsqueda inválido.');
}
