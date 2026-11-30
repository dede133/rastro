import { Client, type ClientConfig, type QueryConfig } from 'pg';
import { setTimeout as delay } from 'node:timers/promises';

export class SqlReadinessError extends Error {
  readonly code: 'SQL_UNAVAILABLE' | 'SQL_CONFIGURATION' | 'SQL_CHECK_FAILED';
  readonly attempts: number;
  readonly sqlState?: string;
  constructor(code: SqlReadinessError['code'], attempts: number, sqlState?: string) {
    const messages = {
      SQL_UNAVAILABLE: 'La base de destino no respondió por TCP/SQL dentro del plazo.',
      SQL_CONFIGURATION: 'Configuración SQL rechazada; revisar destino, usuario y credenciales. No se reintenta.',
      SQL_CHECK_FAILED: 'La comprobación SQL falló por un error no transitorio. No se reintenta.',
    };
    super(`${messages[code]} Intentos: ${attempts}${sqlState ? `; código: ${sqlState}` : ''}.`);
    this.code = code; this.attempts = attempts; this.sqlState = sqlState;
  }
}

function transient(error: unknown) {
  const {code, message} = error as {code?: string; message?: string};
  return ['ECONNREFUSED','ECONNRESET','ETIMEDOUT','EHOSTUNREACH','ENETUNREACH','EPIPE','EAI_AGAIN','57P03','57P01','08000','08001','08003','08006'].includes(code ?? '')
    || ['Connection terminated unexpectedly','Connection terminated','timeout expired','Query read timeout'].includes(message ?? '');
}

/** Solo SELECT de disponibilidad: nunca envolver aquí migraciones ni pruebas. */
export async function waitForSql(config: ClientConfig, options: {timeoutMs?: number; retryMs?: number; attemptTimeoutMs?: number} = {}) {
  const {timeoutMs = 30000, retryMs = 200, attemptTimeoutMs = 2000} = options;
  if (!config.host || !config.database || !config.user || !Number.isInteger(config.port) || config.port! <= 0 || config.port! > 65535
    || ![timeoutMs,retryMs,attemptTimeoutMs].every(n => Number.isFinite(n) && n > 0)) throw new SqlReadinessError('SQL_CONFIGURATION',0);
  const deadline = performance.now() + timeoutMs;
  let attempts = 0;
  while (performance.now() < deadline) {
    attempts++;
    const attemptDeadline = Math.min(deadline,performance.now()+attemptTimeoutMs);
    const client = new Client({...config,connectionTimeoutMillis:Math.max(1,Math.ceil(attemptDeadline-performance.now()))});
    client.on('error', () => {}); // El fallo de connect/query se clasifica debajo; sin logs privados.
    try {
      await client.connect();
      // pg 8 admite query_timeout por consulta, aunque @types/pg solo lo declara en ClientConfig.
      const query: QueryConfig & Pick<ClientConfig,'query_timeout'> = {
        text:'SELECT current_database() AS database, current_user AS username, 1 AS ready',
        query_timeout:Math.max(1,Math.ceil(attemptDeadline-performance.now())),
      };
      const result = await client.query(query);
      const row = result.rows[0];
      if (row?.ready !== 1 || row.database !== config.database || row.username !== config.user) throw new SqlReadinessError('SQL_CONFIGURATION',attempts);
      return {attempts, database:row.database as string, user:row.username as string};
    } catch (error) {
      if (error instanceof SqlReadinessError) throw error;
      if (!transient(error)) {
        const code = (error as {code?: string}).code;
        throw new SqlReadinessError(code?.startsWith('28') || ['3D000','42501','ENOTFOUND'].includes(code ?? '') ? 'SQL_CONFIGURATION' : 'SQL_CHECK_FAILED',attempts,code);
      }
    } finally { await client.end(); }
    const remaining = deadline-performance.now();
    if (remaining > 0) await delay(Math.min(retryMs,remaining));
  }
  throw new SqlReadinessError('SQL_UNAVAILABLE',attempts);
}
