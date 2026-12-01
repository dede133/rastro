import type { EventInput } from '../server/model/time.ts';

export type Position = { longitude: number; latitude: number };
export type PublicZone = {
  center: { type:'Point'; coordinates:[number,number] };
  cell: { type:'Polygon'; coordinates:number[][][] };
};
export type PublicLoss = PublicZone & {
  id:string; author_alias:string; case_kind:'loss'; state:'active'|'closed';
  species:string; description:string; event_kind:'exact'|'approximate'|'unknown';
  event_start:string|null; event_end:string|null; event_end_inclusive:boolean;
  event_zone:string; event_source:EventInput; cell_x:number; cell_y:number;
  location_approximate:true; grid_version:number; public_revision:number;
  published_at:string; public_updated_at:string;
};
export type LossErrors = Partial<Record<'species'|'description'|'event'|'position'|'photo'|'form',string>>;
export type PublicResults = {items:PublicLoss[];page:number;hasMore:boolean};

const moment = (value:{local:string;offset?:string}) => value.local.replace('T',' · ') + (value.offset ? ` (UTC${value.offset})` : '');
export function eventLabel(source:EventInput):string {
  if (source.kind === 'unknown') return 'Momento desconocido';
  if (source.kind === 'exact') return `${moment(source.at)} · ${source.zone ?? 'Europe/Madrid'}`;
  if ('day' in source) return `Día aproximado: ${source.day} · ${source.zone ?? 'Europe/Madrid'}`;
  return `Entre ${moment(source.start)} y ${moment(source.end)} · ${source.zone ?? 'Europe/Madrid'}`;
}
