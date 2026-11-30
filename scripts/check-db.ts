import { getDatabase } from '../src/server/db.ts';

const mode = process.argv[2];
if (mode && !['--seed', '--verify'].includes(mode)) {
  console.error('Uso: npm run check:db -- [--seed|--verify]');
  process.exit(1);
}

let database: ReturnType<typeof getDatabase> | undefined;
try {
  database = getDatabase();
  const version = await database.query<{ version: string }>('SELECT PostGIS_Version() AS version');
  console.log(JSON.stringify({ database: 'ok', postgis: version.rows[0].version }));
  if (mode === '--seed') {
    await database.query('CREATE SCHEMA IF NOT EXISTS ras001_verification');
    await database.query('CREATE TABLE IF NOT EXISTS ras001_verification.probes (id text PRIMARY KEY, value text NOT NULL)');
    await database.query('INSERT INTO ras001_verification.probes (id, value) VALUES ($1, $2) ON CONFLICT (id) DO UPDATE SET value = EXCLUDED.value', ['persistence', 'ras001-synthetic-data']);
    console.log('Dato sintético de persistencia guardado en ras001_verification.probes.');
  } else if (mode === '--verify') {
    const result = await database.query<{ value: string }>('SELECT value FROM ras001_verification.probes WHERE id = $1', ['persistence']);
    if (result.rows[0]?.value !== 'ras001-synthetic-data') throw new Error('Dato sintético ausente.');
    console.log('Dato sintético conservado.');
  }
} catch {
  console.error('Comprobación de base de datos fallida. Revisa el servicio, la configuración y la extensión PostGIS; no se muestran credenciales.');
  process.exitCode = 1;
} finally {
  await database?.end();
}
