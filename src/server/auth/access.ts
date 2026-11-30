import 'server-only';
import { randomUUID } from 'node:crypto';
import { and,eq,sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { Pool } from 'pg';
import type { RastroAuth } from './auth.ts';
import { neutralAlias } from './config.ts';
import { account,localIdentity,session,user } from './schema.ts';
import { accounts } from '../model/schema.ts';

export class AccessError extends Error {
  readonly status: 401 | 403;
  constructor(status: 401 | 403) { super(status === 401 ? 'Sesión requerida.' : 'Cuenta no habilitada.');this.status=status; }
}
export function authAccess(pool: Pool, auth: RastroAuth) {
  const db=drizzle(pool);
  async function resolve(headers: Headers) {
    // Consulta siempre servidor/base; sin cookie-cache ni identidad aportada por el cliente.
    const result=await auth.api.getSession({headers,returnHeaders:true});
    if (!result.response) return {state:'anonymous' as const,headers:result.headers};
    const authId=result.response.user.id;
    const local=await db.transaction(async tx=>{
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${authId},3))`);
      const [provider]=await tx.select({id:account.id}).from(account).where(and(eq(account.userId,authId),eq(account.providerId,'google')));
      if (!provider) throw new AccessError(401);
      await tx.select({id:user.id}).from(user).where(eq(user.id,authId)).for('key share');
      const [mapping]=await tx.select().from(localIdentity).where(eq(localIdentity.authUserId,authId));
      if (mapping) {
        const [existing]=await tx.select().from(accounts).where(eq(accounts.id,mapping.localAccountId)).for('share');
        return existing;
      }
      const [created]=await tx.insert(accounts).values({id:randomUUID(),alias:neutralAlias()}).returning();
      await tx.insert(localIdentity).values({authUserId:authId,localAccountId:created.id});
      return created;
    });
    if (local.state !== 'active') {
      await db.delete(session).where(eq(session.userId,authId));
      return {state:'suspended' as const,headers:result.headers};
    }
    return {state:'active' as const,headers:result.headers,account:local};
  }
  return {
    resolve,
  };
}
