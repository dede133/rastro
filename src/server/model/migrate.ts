import 'server-only';
import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import type { Pool } from 'pg';

export async function migrate(pool: Pool, directory = new URL('../../../migrations/', import.meta.url)) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query("SELECT pg_advisory_xact_lock(25831, 2)");
    await client.query('CREATE TABLE IF NOT EXISTS rastro_migration (name text PRIMARY KEY, sha256 text NOT NULL, applied_at timestamptz NOT NULL DEFAULT transaction_timestamp())');
    const names = (await readdir(directory)).filter(n => /^\d{4}_[a-z0-9_]+\.sql$/.test(n)).sort();
    for (const name of names) {
      // El mismo archivo conserva el hash al pasar entre checkout Windows y Linux.
      const source = (await readFile(new URL(name, directory), 'utf8')).replace(/\r\n/g, '\n');
      const hash = createHash('sha256').update(source).digest('hex');
      const prior = await client.query('SELECT sha256 FROM rastro_migration WHERE name = $1', [name]);
      if (prior.rowCount) {
        if (prior.rows[0].sha256 !== hash) throw new Error('Una migración aplicada ha cambiado.');
        continue;
      }
      await client.query(source); // Solo archivos SQL versionados, nunca entrada de usuario.
      await client.query('INSERT INTO rastro_migration(name, sha256) VALUES ($1, $2)', [name, hash]);
    }
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally { client.release(); }
}
