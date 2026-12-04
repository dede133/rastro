import { createHash } from 'node:crypto';
import { Pool } from 'pg';
import { migrate } from '../src/server/model/migrate.ts';
if (!/^rastro-ras00[234]-test-[a-f0-9]{12}$/.test(process.env.RAS002_TEST_PROJECT ?? '')
  || process.env.PGDATABASE !== 'rastro_ras002_test' || process.env.PGHOST !== '127.0.0.1') throw new Error('Base aislada obligatoria.');
const pool = new Pool({password:process.env.POSTGRES_PASSWORD});
try {
  await migrate(pool);
  const rows = [];
  for (const name of ['rastro_migration','grid_configuration','local_account','google_identity','notice','animal_case','private_location',
    'auth_user','auth_account','auth_session','auth_verification','auth_local_account','notice_photo','sighting',
    'suggestion_rules','suggestion','suggestion_evaluation','suggestion_notification','suggestion_rating']) {
    const result = await pool.query(`SELECT COALESCE(jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)::text),'[]'::jsonb) data FROM ${name} t`);
    rows.push(result.rows[0].data);
  }
  if (rows[4].length < 2 || rows[4].length !== rows[5].length + rows[13].length || rows[4].length !== rows[6].length) throw new Error('Dominio incompleto.');
  console.log(createHash('sha256').update(JSON.stringify(rows)).digest('hex'));
} finally { await pool.end(); }
