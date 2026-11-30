import { getDatabase } from '../src/server/db.ts';
import { migrate } from '../src/server/model/migrate.ts';
const pool = getDatabase();
try {
  await migrate(pool);
  console.log('Migraciones Rastro aplicadas.');
} catch {
  console.error('No se pudieron aplicar las migraciones Rastro.');
  process.exitCode = 1;
} finally { await pool.end(); }
