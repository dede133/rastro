import 'server-only';
import { Pool } from 'pg';

const state = globalThis as typeof globalThis & { rastroDatabase?: Pool };

export function getDatabase(): Pool {
  if (!state.rastroDatabase) {
    if (!process.env.POSTGRES_PASSWORD) {
      throw new Error('Falta configurar POSTGRES_PASSWORD en el servidor.');
    }
    const pool = new Pool({
      host: process.env.PGHOST ?? '127.0.0.1',
      port: Number(process.env.PGPORT ?? '54329'),
      database: process.env.PGDATABASE ?? 'rastro',
      user: process.env.PGUSER ?? 'rastro',
      password: process.env.POSTGRES_PASSWORD,
      max: 5,
      connectionTimeoutMillis: 5000,
      idleTimeoutMillis: 10000,
    });
    pool.on('error', () => console.error('Conexión inactiva de base de datos interrumpida.'));
    state.rastroDatabase = pool;
  }
  return state.rastroDatabase;
}
