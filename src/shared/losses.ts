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
