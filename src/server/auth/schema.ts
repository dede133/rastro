import 'server-only';
import { boolean, index, pgTable, text, timestamp, unique, uuid } from 'drizzle-orm/pg-core';
import { accounts } from '../model/schema.ts';
const date = (name: string) => timestamp(name,{withTimezone:true,mode:'date'});
// Mapeo Better Auth 1.7.27; las restricciones SQL se conservan en 0002.
export const user = pgTable('auth_user',{
  id:text('id').primaryKey(),name:text('name').notNull(),email:text('email').notNull().unique(),
  emailVerified:boolean('email_verified').notNull().default(false),image:text('image'),
  createdAt:date('created_at').notNull().defaultNow(),updatedAt:date('updated_at').notNull().defaultNow(),
});
export const session = pgTable('auth_session',{
  id:text('id').primaryKey(),token:text('token').notNull().unique(),userId:text('user_id').notNull().references(()=>user.id,{onDelete:'cascade'}),
  expiresAt:date('expires_at').notNull(),createdAt:date('created_at').notNull().defaultNow(),updatedAt:date('updated_at').notNull().defaultNow(),
  ipAddress:text('ip_address'),userAgent:text('user_agent'),
}, t=>[index('auth_session_user_idx').on(t.userId)]);
export const account = pgTable('auth_account',{
  id:text('id').primaryKey(),accountId:text('account_id').notNull(),providerId:text('provider_id').notNull(),
  userId:text('user_id').notNull().references(()=>user.id,{onDelete:'cascade'}),
  accessToken:text('access_token'),refreshToken:text('refresh_token'),idToken:text('id_token'),
  accessTokenExpiresAt:date('access_token_expires_at'),refreshTokenExpiresAt:date('refresh_token_expires_at'),scope:text('scope'),password:text('password'),
  createdAt:date('created_at').notNull().defaultNow(),updatedAt:date('updated_at').notNull().defaultNow(),
},t=>[unique('auth_provider_subject_unique').on(t.providerId,t.accountId),index('auth_account_user_idx').on(t.userId)]);
export const verification = pgTable('auth_verification',{
  id:text('id').primaryKey(),identifier:text('identifier').notNull(),value:text('value').notNull(),expiresAt:date('expires_at').notNull(),
  createdAt:date('created_at').notNull().defaultNow(),updatedAt:date('updated_at').notNull().defaultNow(),
},t=>[index('auth_verification_identifier_idx').on(t.identifier)]);
export const localIdentity = pgTable('auth_local_account',{
  authUserId:text('auth_user_id').primaryKey().references(()=>user.id),
  localAccountId:uuid('local_account_id').notNull().unique().references(()=>accounts.id),
});
