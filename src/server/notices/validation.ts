import 'server-only';
import { normalizeEvent, type EventInput } from '../model/time.ts';
import { validatePosition, type LossInput, type CaseInput, type Position, type SightingInput } from '../model/cases.ts';
import type { LossErrors } from '../../shared/losses.ts';
import { searchInterval,type PublicSearchFilters } from '../model/search.ts';

export class NoticeValidationError extends Error {
  readonly fields:LossErrors;
  constructor(fields:LossErrors) { super('Revisa los campos indicados.');this.fields=fields; }
}
export const isRecord=(value:unknown):value is Record<string,unknown> => !!value && typeof value==='object' && !Array.isArray(value);
export function parsePosition(value:unknown):Position {
  if (!isRecord(value) || Object.keys(value).some(key=>!['longitude','latitude'].includes(key))) throw new NoticeValidationError({position:'Indica una latitud y longitud válidas o selecciona un punto en el mapa.'});
  try { validatePosition(value as Position); } catch { throw new NoticeValidationError({position:'La latitud debe estar entre −90 y 90 y la longitud entre −180 y 180.'}); }
  return {longitude:value.longitude as number,latitude:value.latitude as number};
}
export function parseLoss(value:unknown):LossInput {
  if (!isRecord(value) || Object.keys(value).some(key=>!['species','description','position','event'].includes(key))) throw new NoticeValidationError({form:'La solicitud contiene campos no admitidos.'});
  const fields:LossErrors={};
  if (typeof value.species!=='string' || !value.species.trim() || value.species.trim().length>80) fields.species='Indica la especie (máximo 80 caracteres). Si no la conoces, escribe «Desconocida».';
  if (typeof value.description!=='string' || !value.description.trim() || value.description.trim().length>4000) fields.description='Describe al animal (entre 1 y 4000 caracteres).';
  let position:Position|undefined;
  try { position=parsePosition(value.position); } catch (error) { Object.assign(fields,(error as NoticeValidationError).fields); }
  try { normalizeEvent(value.event as EventInput); } catch (error) {
    fields.event=error instanceof Error && error.message==='Intervalo inválido.' ? 'El final del intervalo debe ser posterior al inicio.'
      : 'Revisa fecha, hora y zona. Una hora repetida requiere un desfase UTC válido y una hora inexistente no se admite.';
  }
  if (Object.keys(fields).length) throw new NoticeValidationError(fields);
  return {species:(value.species as string).trim(),description:(value.description as string).trim(),position:position!,event:value.event as EventInput};
}
export function parseCase(value:unknown):CaseInput {
  if (!isRecord(value) || !['loss','finding'].includes(value.kind as string)) throw new NoticeValidationError({kind:'Selecciona pérdida o hallazgo.'});
  const {kind,...fields}=value;
  return {...parseLoss(fields),kind:kind as CaseInput['kind']};
}
export function parseSighting(value:unknown):SightingInput {
  if (!isRecord(value) || value.kind!=='sighting') throw new NoticeValidationError({kind:'Selecciona avistamiento.'});
  const {kind,caseId,...fields}=value;
  if (caseId!==undefined && (typeof caseId!=='string' || !isNoticeId(caseId)))
    throw new NoticeValidationError({form:'El caso vinculado no es válido. Abre su ficha para volver a intentarlo.'});
  return {...parseLoss(fields),kind,...(caseId===undefined?{}:{caseId})};
}
export function parseRevisions(value:unknown) {
  if (!isRecord(value) || Object.keys(value).sort().join(',')!=='privateRevision,publicRevision' ||
    !Number.isSafeInteger(value.publicRevision) || Number(value.publicRevision)<1 || !Number.isSafeInteger(value.privateRevision) || Number(value.privateRevision)<1)
    throw new NoticeValidationError({form:'Falta una revisión válida. Vuelve a abrir el aviso.'});
  return {publicRevision:Number(value.publicRevision),privateRevision:Number(value.privateRevision)};
}
export function parseQuery(url:URL,extended=false):{page:number;origin?:Position;radius?:number;filters?:PublicSearchFilters} {
  const extra=['kind','species','from','to','zone','fromOffset','toOffset'];
  if ([...url.searchParams.keys()].some(key=>!['page','longitude','latitude','radius',...(extended?extra:[])].includes(key))) throw new NoticeValidationError({form:'Filtro no admitido.'});
  const filters:PublicSearchFilters={};
  if(extended){
    if(extra.some(key=>url.searchParams.getAll(key).length>1))throw new NoticeValidationError({form:'No repitas los parámetros de filtro.'});
    if(url.searchParams.has('kind')){
      const kind=url.searchParams.get('kind')!;
      if(!['loss','finding','sighting'].includes(kind))throw new NoticeValidationError({form:'Selecciona un tipo de aviso válido.'});
      filters.kind=kind as PublicSearchFilters['kind'];
    }
    if(url.searchParams.has('species')){
      const species=url.searchParams.get('species')!.trim();
      if(!species||species.length>80)throw new NoticeValidationError({form:'Indica una especie de entre 1 y 80 caracteres o retira ese filtro.'});
      filters.species=species;
    }
    if(['from','to','zone','fromOffset','toOffset'].some(key=>url.searchParams.has(key))){
      try{
        filters.interval=searchInterval(url.searchParams.get('from')??'',url.searchParams.get('to')??'',url.searchParams.get('zone')??undefined,url.searchParams.get('fromOffset')??undefined,url.searchParams.get('toOffset')??undefined);
      }catch{throw new NoticeValidationError({form:'Revisa inicio, final y zona horaria del filtro. Indica ambos extremos en orden; las horas repetidas requieren un desfase UTC válido.'});}
    }
  }
  const page=Number(url.searchParams.get('page') ?? '1');
  if (!Number.isSafeInteger(page) || page<1 || page>10000) throw new NoticeValidationError({form:'Página no válida.'});
  const keys=['longitude','latitude','radius'];
  const selection=Object.keys(filters).length?{filters}:{};
  if (!keys.some(key=>url.searchParams.has(key))) return {page,...selection};
  if (keys.some(key=>!url.searchParams.get(key)?.trim())) throw new NoticeValidationError({form:'Para buscar por radio, indica latitud, longitud y un radio positivo en metros.'});
  const origin=parsePosition({longitude:Number(url.searchParams.get('longitude')),latitude:Number(url.searchParams.get('latitude'))});
  const radius=Number(url.searchParams.get('radius'));
  if (!Number.isFinite(radius) || radius<=0) throw new NoticeValidationError({form:'El radio debe ser un número positivo en metros.'});
  return {page,origin,radius,...selection};
}
export const isNoticeId=(value:string)=>/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(value);
