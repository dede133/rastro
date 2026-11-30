import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';

// Solo fixtures: no resuelve identidades ni autentica usuarios.
export async function createTestAccount(pool: Pool, alias: string): Promise<string> {
  const id = randomUUID();
  await pool.query('INSERT INTO local_account(id,alias) VALUES($1,$2)', [id, alias]);
  return id;
}
