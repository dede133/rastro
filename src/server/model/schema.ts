import 'server-only';
import { sql } from 'drizzle-orm';
import { customType, integer, jsonb, pgTable, text, timestamp, uuid, boolean } from 'drizzle-orm/pg-core';
import type { CaseKind } from '../../shared/cases.ts';
import type { EventInput } from './time.ts';

// SQL versionado es la fuente de restricciones, índices, columnas generadas y FK diferidas.
// Este mapeo no describe todas las restricciones: conservar UNIQUE/CHECK, FK inversas,
// triggers e índices al añadir migraciones. No regenerar/reemplazar el SQL con push.
// El migrador comprueba la huella del SQL aplicado; usar nuevas migraciones para cambiarlo.
const point = customType<{ data: string }>({ dataType: () => 'geometry(Point,4326)' });
const publicPoint = customType<{ data: string }>({ dataType: () => 'geometry(Point,25831)' });
const instant = (name: string) => timestamp(name, { withTimezone: true, mode: 'string' });

export const accounts = pgTable('local_account', {
  id: uuid('id').primaryKey(), alias: text('alias').notNull(),
  state: text('state').notNull().default('active'), role: text('role').notNull().default('member'),
  createdAt: instant('created_at').notNull().defaultNow(),
});
export const notices = pgTable('notice', {
  id: uuid('id').primaryKey(), authorId: uuid('author_id').notNull().references(() => accounts.id),
  kind: text('kind').notNull().default('case'), species: text('species').notNull(),
  description: text('description').notNull(), visibility: text('visibility').notNull().default('visible'),
  eventKind: text('event_kind').notNull(), eventStart: instant('event_start'), eventEnd: instant('event_end'),
  eventEndInclusive: boolean('event_end_inclusive').notNull(), eventZone: text('event_zone').notNull(),
  eventSource: jsonb('event_source').$type<EventInput>().notNull(),
  cellX: integer('cell_x').notNull(), cellY: integer('cell_y').notNull(),
  publicCenter: publicPoint('public_center').generatedAlwaysAs(sql`ST_SetSRID(ST_MakePoint((cell_x + 0.5) * 500, (cell_y + 0.5) * 500), 25831)`),
  publicRevision: integer('public_revision').notNull().default(1),
  publishedAt: instant('published_at').notNull().defaultNow(), publicUpdatedAt: instant('public_updated_at').notNull().defaultNow(),
});
export const cases = pgTable('animal_case', {
  noticeId: uuid('notice_id').primaryKey().references(() => notices.id),
  kind: text('kind').$type<CaseKind>().notNull().default('loss'), state: text('state').notNull().default('active'),
  closedAt: instant('closed_at'),
});
export const photos = pgTable('notice_photo', {
  noticeId: uuid('notice_id').primaryKey().references(() => notices.id), storageKey: uuid('storage_key').notNull().unique(),
  format: text('format').notNull(), width: integer('width').notNull(), height: integer('height').notNull(), byteSize: integer('byte_size').notNull(),
});
export const sightings = pgTable('sighting', {
  noticeId: uuid('notice_id').primaryKey().references(() => notices.id),
  caseId: uuid('case_id').references(() => cases.noticeId),
});
export const privateLocations = pgTable('private_location', {
  noticeId: uuid('notice_id').primaryKey().references(() => notices.id),
  position: point('position').notNull(), privateRevision: integer('private_revision').notNull().default(1),
  privateUpdatedAt: instant('private_updated_at').notNull().defaultNow(),
});
