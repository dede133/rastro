import 'server-only';
import { randomUUID } from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { Pool,PoolClient } from 'pg';
import { accounts, cases, notices, privateLocations, photos, sightings } from './schema.ts';
import { normalizeEvent, type EventInput } from './time.ts';
import { validateSearchFilters,type PublicSearchFilters } from './search.ts';
import type { PublicCase, PublicZone, CaseKind } from '../../shared/cases.ts';
import { assertPhotoActive } from '../photos/processor.ts';
import { lockSuggestionWrites, reevaluateSuggestions } from './suggestions.ts';

import type { Position } from '../../shared/cases.ts';
export type { Position } from '../../shared/cases.ts';
export type LossInput = { species: string; description: string; position: Position; event: EventInput };
export type CaseInput = LossInput & {kind:CaseKind};
export type SightingInput = LossInput & {kind:'sighting';caseId?:string};
export type NoticeInput = CaseInput|SightingInput;
export type Revisions = { publicRevision: number; privateRevision: number };
export type PhotoReference = {storageKey:string;width:number;height:number;byteSize:number};
// undefined conserva; null retira; una referencia nueva sustituye o añade.
export type PhotoChange = PhotoReference|null|undefined;

export class CaseAccessError extends Error {}
export class CaseConflictError extends Error {}
export class SightingDestinationError extends Error {}

function validText(value: string, max: number) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > max) throw new Error('Texto inválido.');
  return value.trim();
}
export function validatePosition(position: Position) {
  if (!position || !Number.isFinite(position.longitude) || !Number.isFinite(position.latitude)
    || position.longitude < -180 || position.longitude > 180 || position.latitude < -90 || position.latitude > 90) throw new Error('Coordenadas inválidas.');
}
function point(position: Position) {
  return sql`ST_SetSRID(ST_MakePoint(${position.longitude}, ${position.latitude}), 4326)`;
}
function validate(input: LossInput) {
  validatePosition(input.position);
  return { species: validText(input.species, 80), description: validText(input.description, 4000), ...normalizeEvent(input.event) };
}
function canonical(value: unknown): string {
  if (value && typeof value === 'object' && !Array.isArray(value)) return JSON.stringify(Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => [k, canonical(v)])));
  return JSON.stringify(value);
}

const publicFields = sql`n.id, a.alias AS author_alias, COALESCE(c.kind,'sighting') AS case_kind, c.state,
  n.species, n.description, n.event_kind, n.event_start::text, n.event_end::text,
  n.event_end_inclusive, n.event_zone, n.event_source, n.cell_x, n.cell_y, true AS location_approximate, 1 AS grid_version,
  ST_AsGeoJSON(ST_Transform(n.public_center,4326))::json AS center,
  ST_AsGeoJSON(ST_Transform(ST_MakeEnvelope(n.cell_x*500.0,n.cell_y*500.0,(n.cell_x+1.0)*500,(n.cell_y+1.0)*500,25831),4326))::json AS cell,
  n.public_revision, n.published_at::text, n.public_updated_at::text`;
// El vínculo solo se proyecta si el caso sigue visible. Nunca se selecciona su posición.
const linkedField = sql`, (SELECT s.case_id FROM sighting s JOIN notice destination ON destination.id=s.case_id
  WHERE s.notice_id=n.id AND destination.visibility='visible') AS linked_case_id,
  (SELECT c.state FROM sighting s JOIN animal_case c ON c.notice_id=s.case_id
   JOIN notice destination ON destination.id=c.notice_id
   WHERE s.notice_id=n.id AND destination.visibility='visible') AS linked_case_state`;
function publicNotice(row:PublicCase) {
  // Mantener también la forma publicada de las respuestas de casos existentes.
  if(row.case_kind!=='sighting'){delete row.linked_case_id;delete row.linked_case_state;}
  return row;
}

/** Operaciones de servidor; actorId debe proceder de la sesión verificada.
 * No son un mecanismo para aceptar identidad del navegador.
 */
export function caseStore(pool: Pool|PoolClient, onlyKind?:CaseKind, editableSubtype:'case'|'sighting'='case') {
  const db = drizzle(pool);
  type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0];
  async function active(tx: Transaction, actorId: string) {
    const [account] = await tx.select().from(accounts).where(eq(accounts.id, actorId)).for('share');
    if (!account || account.state !== 'active') throw new Error('Cuenta no habilitada.');
  }
  async function projected(tx: Transaction, position: Position) {
    const result = await tx.execute<{ cell: number[] }>(sql`SELECT rastro_cell(ST_Transform(${point(position)},25831)) AS cell`);
    return { cellX: result.rows[0].cell[0], cellY: result.rows[0].cell[1] };
  }
  return {
    async createSighting(actorId:string,input:SightingInput,photo?:PhotoReference,signal?:AbortSignal) {
      assertPhotoActive(signal);
      const data=validate(input);
      if (input.kind!=='sighting' || onlyKind) throw new Error('Tipo de aviso inválido.');
      return db.transaction(async tx=>{
        await lockSuggestionWrites(tx);
        await active(tx,actorId);
        if(input.caseId){
          // Cierre, edición y ocultación escriben esta misma fila. Leer el estado
          // después del bloqueo evita usar la instantánea anterior a una espera.
          const [destination]=await tx.select().from(notices).where(eq(notices.id,input.caseId)).for('share');
          const [animalCase]=await tx.select().from(cases).where(eq(cases.noticeId,input.caseId));
          if(!destination || destination.visibility!=='visible' || !animalCase || animalCase.state!=='active')throw new SightingDestinationError();
        }
        const cell=await projected(tx,input.position),id=randomUUID();
        assertPhotoActive(signal);
        await tx.insert(notices).values({id,authorId:actorId,kind:'sighting',...data,...cell});
        await tx.insert(sightings).values({noticeId:id,caseId:input.caseId??null});
        await tx.insert(privateLocations).values({noticeId:id,position:point(input.position)});
        if(photo)await tx.insert(photos).values({noticeId:id,...photo,format:'webp'});
        await reevaluateSuggestions(tx,id);
        return id;
      },{isolationLevel:'read committed'});
    },
    async create(actorId: string, input: CaseInput, photo?:PhotoReference,signal?:AbortSignal) {
      assertPhotoActive(signal);
      const data = validate(input);
      if (!['loss','finding'].includes(input.kind) || (onlyKind && input.kind!==onlyKind)) throw new Error('Tipo de caso inválido.');
      return db.transaction(async tx => {
        await lockSuggestionWrites(tx);
        await active(tx, actorId);
        const cell = await projected(tx, input.position), id = randomUUID();
        assertPhotoActive(signal);
        await tx.insert(notices).values({ id, authorId: actorId, ...data, ...cell });
        await tx.insert(cases).values({ noticeId: id, kind:input.kind });
        await tx.insert(privateLocations).values({ noticeId: id, position: point(input.position) });
        if(photo)await tx.insert(photos).values({noticeId:id,...photo,format:'webp'});
        await reevaluateSuggestions(tx,id);
        return id; // La promesa de transacción resuelve después de COMMIT.
      },{isolationLevel:'read committed'});
    },
    // Campos y fotografía comparten autorización, bloqueo, revisiones y COMMIT.
    async replace(actorId: string, id: string, expected: Revisions, input: LossInput, photo:PhotoChange=undefined,signal?:AbortSignal) {
      assertPhotoActive(signal);
      const data = validate(input);
      return db.transaction(async tx => {
        await lockSuggestionWrites(tx);
        await active(tx, actorId);
        const [before] = await tx.select().from(notices).where(eq(notices.id, id)).for('update');
        const [caseRow] = editableSubtype==='case'?await tx.select().from(cases).where(eq(cases.noticeId,id)):[];
        const matchesSubtype=editableSubtype==='sighting'?before?.kind==='sighting':!!caseRow&&(!onlyKind||caseRow.kind===onlyKind);
        if (!before || !matchesSubtype || before.authorId !== actorId) throw new CaseAccessError('Recurso no autorizado.');
        const [location] = await tx.select({ revision: privateLocations.privateRevision,
          longitude: sql<number>`ST_X(${privateLocations.position})`, latitude: sql<number>`ST_Y(${privateLocations.position})`,
        }).from(privateLocations).where(eq(privateLocations.noticeId, id));
        if (before.publicRevision !== expected.publicRevision || location.revision !== expected.privateRevision) throw new CaseConflictError('Revisión desactualizada.');
        const [previousPhoto]=photo===undefined?[]:await tx.select().from(photos).where(eq(photos.noticeId,id));
        const photoChanged=photo===null?!!previousPhoto:photo!==undefined&&photo.storageKey!==previousPhoto?.storageKey;
        const cell = await projected(tx, input.position);
        const publicChanged = photoChanged || before.species !== data.species || before.description !== data.description
          || canonical(before.eventSource) !== canonical(data.eventSource) || before.cellX !== cell.cellX || before.cellY !== cell.cellY;
        const privateChanged = location.longitude !== input.position.longitude || location.latitude !== input.position.latitude;
        // Última frontera tras conexión, bloqueos y lecturas. Desde la primera
        // escritura se espera la transacción completa, incluso si se cancela.
        assertPhotoActive(signal);
        if(photoChanged){
          await tx.delete(photos).where(eq(photos.noticeId,id));
          if(photo)await tx.insert(photos).values({noticeId:id,...photo,format:'webp'});
        }
        if (privateChanged) await tx.update(privateLocations).set({ position: point(input.position),
          privateRevision: location.revision + 1, privateUpdatedAt: sql`clock_timestamp()` }).where(eq(privateLocations.noticeId, id));
        if (publicChanged) await tx.update(notices).set({ ...data, ...cell,
          publicRevision: before.publicRevision + 1, publicUpdatedAt: sql`clock_timestamp()` }).where(eq(notices.id, id));
        if (publicChanged) await reevaluateSuggestions(tx,id);
        return { publicRevision: before.publicRevision + Number(publicChanged), privateRevision: location.revision + Number(privateChanged) };
      },{isolationLevel:'read committed'});
    },
    async readOwn(actorId: string, id: string) {
      return db.transaction(async tx => {
        await active(tx, actorId);
        // La misma fila serializa lectura, sustitución y cierre.
        const [notice] = await tx.select().from(notices).where(eq(notices.id,id)).for('share');
        const [animalCase] = editableSubtype==='case'?await tx.select().from(cases).where(eq(cases.noticeId,id)):[];
        const matchesSubtype=editableSubtype==='sighting'?notice?.kind==='sighting':!!animalCase&&(!onlyKind||animalCase.kind===onlyKind);
        if (!notice || notice.authorId!==actorId || !matchesSubtype) throw new CaseAccessError();
        const [location] = await tx.select({longitude:sql<number>`ST_X(${privateLocations.position})`,latitude:sql<number>`ST_Y(${privateLocations.position})`,privateRevision:privateLocations.privateRevision}).from(privateLocations).where(eq(privateLocations.noticeId,id));
        const [photo]=await tx.select({width:photos.width,height:photos.height}).from(photos).where(eq(photos.noticeId,id));
        return {id,kind:animalCase?.kind??'sighting',...(animalCase?{state:animalCase.state}:{}),species:notice.species,description:notice.description,event:notice.eventSource,
          photo:photo??null,
          position:{longitude:location.longitude,latitude:location.latitude},revisions:{publicRevision:notice.publicRevision,privateRevision:location.privateRevision}};
      });
    },
    async close(actorId: string, id: string, expected: Revisions,signal?:AbortSignal) {
      assertPhotoActive(signal);
      return db.transaction(async tx => {
        await lockSuggestionWrites(tx);
        await active(tx, actorId);
        const [notice] = await tx.select().from(notices).where(eq(notices.id,id)).for('update');
        const [animalCase] = await tx.select().from(cases).where(eq(cases.noticeId,id));
        if (!notice || notice.authorId!==actorId || !animalCase || (onlyKind && animalCase.kind!==onlyKind)) throw new CaseAccessError();
        // Un reintento autorizado conserva fecha y revisiones del primer cierre.
        if (animalCase.state==='closed') return;
        const [location] = await tx.select().from(privateLocations).where(eq(privateLocations.noticeId,id));
        if (notice.publicRevision!==expected.publicRevision || location.privateRevision!==expected.privateRevision) throw new CaseConflictError();
        assertPhotoActive(signal);
        await tx.update(cases).set({state:'closed',closedAt:sql`clock_timestamp()`}).where(eq(cases.noticeId,id));
        await tx.update(notices).set({publicRevision:notice.publicRevision+1,publicUpdatedAt:sql`clock_timestamp()`}).where(eq(notices.id,id));
        await reevaluateSuggestions(tx,id);
      },{isolationLevel:'read committed'});
    },
    async readPublic(id: string) {
      const result = await db.execute<PublicCase>(sql`SELECT ${publicFields} ${onlyKind?sql``:linkedField} FROM notice n LEFT JOIN animal_case c ON c.notice_id=n.id
        JOIN local_account a ON a.id=n.author_id WHERE n.id=${id} AND n.visibility='visible' ${onlyKind ? sql`AND c.kind=${onlyKind}` : sql``}`);
      return result.rows[0] ? publicNotice(result.rows[0]) : null;
    },
    async previewLocation(position: Position) {
      validatePosition(position);
      const result=await db.execute<PublicZone>(sql`WITH p AS (
        SELECT rastro_cell(ST_Transform(${point(position)},25831)) AS c
      ) SELECT ST_AsGeoJSON(ST_Transform(ST_SetSRID(ST_MakePoint((c[1]+0.5)*500,(c[2]+0.5)*500),25831),4326))::json AS center,
        ST_AsGeoJSON(ST_Transform(ST_MakeEnvelope(c[1]*500.0,c[2]*500.0,(c[1]+1.0)*500,(c[2]+1.0)*500,25831),4326))::json AS cell FROM p`);
      return result.rows[0];
    },
    async listPublic(page: number, origin?: Position, radius?: number,filters:PublicSearchFilters={}) {
      validateSearchFilters(filters);
      if (!Number.isSafeInteger(page) || page<1 || page>10000) throw new Error('Página inválida.');
      if (origin) { validatePosition(origin); if (radius===undefined || !Number.isFinite(radius) || radius<=0) throw new Error('Radio inválido.'); }
      const spatial=origin ? sql`AND ST_DWithin(n.public_center,ST_Transform(${point(origin)},25831),${radius})` : sql``;
      const distance=origin ? sql`ST_Distance(n.public_center,ST_Transform(${point(origin)},25831)),` : sql``;
      const kind=filters.kind?sql`AND COALESCE(c.kind,'sighting')=${filters.kind}`:sql``;
      const species=filters.species?sql`AND lower(btrim(n.species))=lower(btrim(${filters.species}))`:sql``;
      // Filtro cerrado; el final de un día aproximado almacenado es exclusivo.
      // Los desconocidos (extremos nulos) no satisfacen un filtro de fecha activo.
      const temporal=filters.interval?sql`AND n.event_start<=${filters.interval.end}::timestamptz
        AND (n.event_end>${filters.interval.start}::timestamptz OR (n.event_end=${filters.interval.start}::timestamptz AND n.event_end_inclusive))`:sql``;
      const result=await db.execute<PublicCase>(sql`SELECT ${publicFields} ${onlyKind?sql``:linkedField} FROM notice n LEFT JOIN animal_case c ON c.notice_id=n.id
        JOIN local_account a ON a.id=n.author_id WHERE n.visibility='visible' AND (c.state='active' OR n.kind='sighting') ${onlyKind ? sql`AND c.kind=${onlyKind}` : sql``} ${spatial} ${kind} ${species} ${temporal}
        ORDER BY ${distance} n.published_at DESC,n.id LIMIT 26 OFFSET ${(page-1)*25}`);
      return {items:result.rows.slice(0,25).map(publicNotice),page,hasMore:result.rows.length>25};
    },
    async linkedSightings(id:string,page:number) {
      if (!Number.isSafeInteger(page) || page<1 || page>10000) throw new Error('Página inválida.');
      const result=await db.execute<PublicCase>(sql`SELECT ${publicFields} ${linkedField}
        FROM notice n JOIN sighting s ON s.notice_id=n.id LEFT JOIN animal_case c ON c.notice_id=n.id
        JOIN local_account a ON a.id=n.author_id
        JOIN notice destination ON destination.id=s.case_id
        WHERE s.case_id=${id} AND destination.visibility='visible' AND n.visibility='visible'
        ORDER BY n.published_at DESC,n.id LIMIT 26 OFFSET ${(page-1)*25}`);
      return {items:result.rows.slice(0,25),page,hasMore:result.rows.length>25};
    },
    async readOwnPosition(actorId: string, id: string) {
      return db.transaction(async tx => {
        await active(tx, actorId);
        const [own] = await tx.select({ longitude: sql<number>`ST_X(${privateLocations.position})`,
          latitude: sql<number>`ST_Y(${privateLocations.position})`, privateRevision: privateLocations.privateRevision,
          privateUpdatedAt: privateLocations.privateUpdatedAt,
        }).from(privateLocations).innerJoin(notices, eq(notices.id, privateLocations.noticeId))
          .where(and(eq(notices.id, id), eq(notices.authorId, actorId)));
        if (!own) throw new CaseAccessError('Recurso no autorizado.');
        return own;
      });
    },
  };
}
