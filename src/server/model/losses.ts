import 'server-only';
import type { Pool,PoolClient } from 'pg';
import { caseStore,type LossInput } from './cases.ts';
export { validatePosition } from './cases.ts';
export type { LossInput,Position,Revisions } from './cases.ts';

// Adaptador interno conservado para p?rdidas y sus pruebas existentes.
export function lossStore(pool:Pool|PoolClient) {
  const store=caseStore(pool,'loss');
  return {...store,create:(actorId:string,input:LossInput,photo?:{storageKey:string;width:number;height:number;byteSize:number})=>store.create(actorId,{...input,kind:'loss'},photo)};
}
