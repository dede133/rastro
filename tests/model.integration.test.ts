import { createTestAccount } from './helpers/accounts.ts';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, writeFile, unlink, rmdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { test } from 'node:test';
import { Pool } from 'pg';
import { lossStore, type LossInput, type Position } from '../src/server/model/losses.ts';
import { migrate } from '../src/server/model/migrate.ts';
import { waitForSql } from '../scripts/lib/sql-readiness.ts';

if (!/^rastro-ras002-test-[a-f0-9]{12}$/.test(process.env.RAS002_TEST_PROJECT ?? '')
  || process.env.PGDATABASE !== 'rastro_ras002_test' || process.env.PGHOST !== '127.0.0.1') throw new Error('Ejecutar mediante npm run test:model sobre recursos aislados.');
const pool = new Pool({ password: process.env.POSTGRES_PASSWORD, max: 5 });
const store = lossStore(pool);
// Comprobación SQL del modelo espacial; todavía no existe una API de búsqueda pública.
async function search(origin: Position, radius: number) {
  const result=await pool.query<{id:string;distance_m:number}>(`
    SELECT n.id,ST_Distance(n.public_center,q.origin) AS distance_m
    FROM notice n JOIN animal_case c ON c.notice_id=n.id
    CROSS JOIN (SELECT ST_Transform(ST_SetSRID(ST_MakePoint($1,$2),4326),25831) AS origin) q
    WHERE n.visibility='visible' AND c.state='active'
      AND ST_DWithin(n.public_center,q.origin,$3)
    ORDER BY distance_m,n.published_at DESC,n.id`,[origin.longitude,origin.latitude,radius]);
  return result.rows;
}
const input = (position: Position): LossInput => ({species:'dog',description:'Pérdida sintética RAS-002',position,event:{kind:'unknown'}});

async function rejectedSQL(query: string, values: unknown[] = [], code = '23514') {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await assert.rejects(async () => { await client.query(query,values); await client.query('COMMIT'); }, {code});
  } finally { await client.query('ROLLBACK'); client.release(); }
}
async function position(x: number,y: number): Promise<Position> {
  const {rows:[p]} = await pool.query('SELECT ST_X(p) AS longitude,ST_Y(p) AS latitude FROM (SELECT ST_Transform(ST_SetSRID(ST_MakePoint($1,$2),25831),4326) p) q',[x,y]);
  return p;
}
async function counts() {
  return (await pool.query('SELECT (SELECT count(*)::int FROM notice) n,(SELECT count(*)::int FROM animal_case) c,(SELECT count(*)::int FROM private_location) p')).rows[0];
}

test('RAS-002: migraciones, integridad, tiempo, geografía, revisiones y transacciones', async t => {
  try {
    await t.test('SQL disponible en el destino; credenciales y base incorrectas no se reintentan', async () => {
      const config = {host:'127.0.0.1',port:Number(process.env.PGPORT),user:process.env.PGUSER,
        database:process.env.PGDATABASE,password:process.env.POSTGRES_PASSWORD};
      assert.equal((await waitForSql(config)).database,'rastro_ras002_test');
      await assert.rejects(waitForSql({...config,password:'synthetic-deliberately-invalid'},{timeoutMs:1000}),
        {code:'SQL_CONFIGURATION',sqlState:'28P01',attempts:1});
      await assert.rejects(waitForSql({...config,database:'synthetic_nonexistent_database'},{timeoutMs:1000}),
        {code:'SQL_CONFIGURATION',sqlState:'3D000',attempts:1});
    });
    await t.test('migración limpia, repetida y concurrente; hash y fallo atómico', async () => {
      assert.equal((await pool.query("SELECT to_regclass('notice') present")).rows[0].present,null);
      await Promise.all([migrate(pool),migrate(pool)]); await migrate(pool);
      assert.equal((await pool.query('SELECT count(*)::int n FROM rastro_migration')).rows[0].n,1);
      assert.deepEqual((await pool.query('SELECT * FROM grid_configuration')).rows[0],{version:1,srid:25831,cell_size_m:500,origin_x:0,origin_y:0});
      const directory = await mkdtemp(path.join(tmpdir(),'rastro-ras002-migration-'));
      const url = pathToFileURL(directory + path.sep);
      try {
        const source = await readFile(new URL('../migrations/0001_ras002.sql',import.meta.url),'utf8');
        await writeFile(new URL('0001_ras002.sql',url),source.replace(/\r?\n/g,'\r\n'));
        await migrate(pool,url); // Hash portable entre Windows y Linux.
        await writeFile(new URL('0001_ras002.sql',url),'SELECT 1;');
        await assert.rejects(migrate(pool,url),/ha cambiado/);
        await unlink(new URL('0001_ras002.sql',url));
        await writeFile(new URL('0002_failure.sql',url),'CREATE TABLE must_rollback(id integer); SELECT 1/0;');
        await assert.rejects(migrate(pool,url));
        assert.equal((await pool.query("SELECT to_regclass('must_rollback') present")).rows[0].present,null);
        assert.equal((await pool.query('SELECT count(*)::int n FROM rastro_migration')).rows[0].n,1);
      } finally {
        await unlink(new URL('0002_failure.sql',url)).catch(() => {});
        await rmdir(directory);
      }
    });
    const author = await createTestAccount(pool,'Autor sintético');
    const other = await createTestAccount(pool,'Otra cuenta');
    const admin = await createTestAccount(pool,'Administración sintética');
    await pool.query("UPDATE local_account SET role='admin' WHERE id=$1",[admin]);
    const a = await position(430499,4580250), b = await position(430501,4580250), q = await position(430250,4580250);
    const idA = await store.create(author,input(a)), idB = await store.create(author,input(b));
    await t.test('autoría, cuentas activas y claves', async () => {
      await rejectedSQL('UPDATE notice SET author_id=$1 WHERE id=$2',[randomUUID(),idA],'23503');
      await assert.rejects(store.create(randomUUID(),input(a)),/Cuenta no habilitada/);
      await assert.rejects(store.replace(other,idA,{publicRevision:1,privateRevision:1},input(a)),/no autorizado/);
      await assert.rejects(store.replace(admin,idA,{publicRevision:1,privateRevision:1},input(a)),/no autorizado/);
      await assert.rejects(store.readOwnPosition(admin,idA),/no autorizado/);
      await assert.rejects(store.readOwnPosition(other,idA),/no autorizado/);
    });
    await t.test('subtipo total/exclusivo, integridad y estados independientes',async () => {
      await rejectedSQL("UPDATE notice SET kind='sighting' WHERE id=$1",[idA]);
      await rejectedSQL("UPDATE animal_case SET kind='finding' WHERE notice_id=$1",[idA]);
      await rejectedSQL('INSERT INTO animal_case(notice_id) VALUES($1)',[randomUUID()],'23503');
      await rejectedSQL('DELETE FROM animal_case WHERE notice_id=$1',[idA],'23503');
      await rejectedSQL('DELETE FROM private_location WHERE notice_id=$1',[idA],'23503');
      await rejectedSQL('INSERT INTO animal_case(notice_id) VALUES($1)',[idA],'23505');
      await rejectedSQL("UPDATE animal_case SET state='closed' WHERE notice_id=$1",[idA]);
      await rejectedSQL(`INSERT INTO notice(id,author_id,species,description,event_kind,event_end_inclusive,event_zone,event_source,cell_x,cell_y)
        SELECT $1,author_id,species,description,event_kind,event_end_inclusive,event_zone,event_source,cell_x,cell_y FROM notice WHERE id=$2`,[randomUUID(),idA],'23503');
      await pool.query("UPDATE animal_case SET state='closed',closed_at=now() WHERE notice_id=$1",[idA]);
      assert.equal((await store.readPublic(idA))!.state,'closed');
      assert.equal((await search(q,300)).some(r=>r.id===idA),false);
      await pool.query("UPDATE notice SET visibility='hidden' WHERE id=$1",[idA]);
      assert.equal(await store.readPublic(idA),null);
      assert.equal((await store.readOwnPosition(author,idA)).privateRevision,1);
      await pool.query("UPDATE local_account SET state='suspended' WHERE id=$1",[author]);
      await assert.rejects(store.readOwnPosition(author,idA),/no habilitada/);
      await assert.rejects(store.create(author,input(a)),/no habilitada/);
      await assert.rejects(store.replace(author,idA,{publicRevision:1,privateRevision:1},input(a)),/no habilitada/);
      assert.equal((await store.readPublic(idB))!.id,idB); // Suspensión no oculta por sí misma.
      await pool.query("UPDATE local_account SET state='active' WHERE id=$1",[author]);
      await pool.query("UPDATE notice SET visibility='visible' WHERE id=$1",[idA]);
      await pool.query("UPDATE animal_case SET state='active',closed_at=NULL WHERE notice_id=$1",[idA]);
    });
    await t.test('coordenadas, SRID, geometrías y derivación rechazadas sin persistencia parcial', async () => {
      for (const position of [{longitude:181,latitude:41},{longitude:2,latitude:91},{longitude:NaN,latitude:41},{longitude:Infinity,latitude:41}]) {
        await assert.rejects(store.create(author,input(position)),/Coordenadas/);
      }
      for (const geometry of ['SRID=4326;POINT(181 41)','SRID=4326;POINT(2 91)','SRID=4326;POINT EMPTY','SRID=4326;POINT(NaN 41)']) {
        await rejectedSQL('UPDATE private_location SET position=ST_GeomFromEWKT($1) WHERE notice_id=$2',[geometry,idA]);
      }
      await rejectedSQL('UPDATE private_location SET position=ST_SetSRID(ST_MakePoint(2,41),25831) WHERE notice_id=$1',[idA],'22023');
      await rejectedSQL('UPDATE notice SET cell_x=cell_x+1 WHERE id=$1',[idA]);
      await rejectedSQL('UPDATE grid_configuration SET origin_x=1');
      const result = await pool.query("SELECT indexdef FROM pg_indexes WHERE indexname='notice_public_center_gist'");
      assert.match(result.rows[0].indexdef,/USING gist \(public_center\)/);
    });
    await t.test('tiempos nulos, restricciones, precisión, días DST y persistencia de zona', async () => {
      const initial = await store.readPublic(idA);
      assert.equal(initial!.event_start,null); assert.equal(initial!.event_end,null);
      for (const statement of [
        "event_start=now()", "event_zone='Europe/Invalid'", "event_kind='invented'",
        "event_kind='exact',event_start=now(),event_end=now()+interval '1 hour',event_end_inclusive=true,event_source='{}'::jsonb",
        "event_kind='approximate',event_start=now(),event_end=now()-interval '1 hour'",
      ]) await rejectedSQL(`UPDATE notice SET ${statement} WHERE id=$1`,[idA]);
      for (const [day,hours] of [['2026-03-29',23],['2026-10-25',25]] as const) {
        const id = await store.create(author,{...input(a),event:{kind:'approximate',day}});
        const value = await store.readPublic(id);
        assert.equal((Date.parse(value!.event_end as string)-Date.parse(value!.event_start as string))/3600000,hours);
        assert.equal(value!.event_end_inclusive,false);
        assert.equal(value!.event_zone,'Europe/Madrid');
        assert.deepEqual(value!.event_source,{kind:'approximate',day,zone:'Europe/Madrid'});
      }
      const exact = await store.create(author,{...input(a),event:{kind:'exact',at:{local:'2026-11-20T12:00'}}});
      const exactValue = await store.readPublic(exact);
      assert.equal(Date.parse(exactValue!.event_start as string),Date.parse('2026-11-20T11:00:00Z'));
      assert.equal(exactValue!.event_start,exactValue!.event_end);
      assert.deepEqual(exactValue!.event_source,{kind:'exact',at:{local:'2026-11-20T12:00'},zone:'Europe/Madrid'});
      const approximate = await store.create(author,{...input(a),event:{kind:'approximate',start:{local:'2026-11-20T11:00'},end:{local:'2026-11-20T13:00:30'}}});
      const approximateValue = await store.readPublic(approximate);
      assert.equal(approximateValue!.event_end_inclusive,true);
      assert.equal(Date.parse(approximateValue!.event_start as string),Date.parse('2026-11-20T10:00:00Z'));
      assert.equal(Date.parse(approximateValue!.event_end as string),Date.parse('2026-11-20T12:00:30Z'));
      for (const event of [{kind:'exact',at:{local:'2026-03-29T02:30'}},{kind:'approximate',day:'2026-02-30'}] as const) {
        const before = await counts(); await assert.rejects(store.create(author,{...input(a),event})); assert.deepEqual(await counts(),before);
      }
    });
    await t.test('store.create rechaza segundos inválidos sin datos parciales y conserva 00/59 sin discrepancias', async () => {
      const beforePublic = await store.readPublic(idA);
      for (const seconds of ['60','61','99']) {
        const local = `2026-11-20T12:00:${seconds}`;
        for (const event of [
          {kind:'exact',at:{local}},
          {kind:'approximate',start:{local},end:{local:'2026-11-20T13:00:00'}},
          {kind:'approximate',start:{local:'2026-11-20T11:00:00'},end:{local}},
        ] as const) {
          const beforeCounts = await counts();
          await assert.rejects(store.create(author,{...input(a),event}),{message:'Segundos fuera de 00–59.'});
          assert.deepEqual(await counts(),beforeCounts);
        }
      }
      assert.deepEqual(await store.readPublic(idA),beforePublic);
      for (const seconds of ['00','59']) {
        const local = `2026-11-20T12:00:${seconds}`;
        const event = {kind:'exact',at:{local}} as const;
        const value = await store.readPublic(await store.create(author,{...input(a),event}));
        assert.deepEqual(value!.event_source,{...event,zone:'Europe/Madrid'});
        assert.equal(Date.parse(value!.event_start as string),Date.parse(`2026-11-20T11:00:${seconds}Z`));
        assert.equal(value!.event_start,value!.event_end);
        const range = {kind:'approximate',start:{local},end:{local:`2026-11-20T13:00:${seconds}`}} as const;
        const interval = await store.readPublic(await store.create(author,{...input(a),event:range}));
        assert.deepEqual(interval!.event_source,{...range,zone:'Europe/Madrid'});
        assert.equal(Date.parse(interval!.event_start as string),Date.parse(`2026-11-20T11:00:${seconds}Z`));
        assert.equal(Date.parse(interval!.event_end as string),Date.parse(`2026-11-20T12:00:${seconds}Z`));
      }
    });
    await t.test('bordes únicos, negativos y esquinas en metros, sin tolerancia que desplace la frontera', async () => {
      for (const [x,y,expected] of [[499,250,[0,0]],[500,250,[1,0]],[500,500,[1,1]],[0,0,[0,0]],[-0.001,-500,[-1,-1]],[-500.001,0,[-2,0]],[430500,4580500,[861,9161]]] as const) {
        const row = await pool.query('SELECT rastro_cell(ST_SetSRID(ST_MakePoint($1,$2),25831)) cell',[x,y]);
        assert.deepEqual(row.rows[0].cell,expected);
      }
    });
    await t.test('PostGIS: contigüidad, radios inclusivos y métrica de centros públicos', async () => {
      const near = await search(q,300);
      assert(near.some(r=>r.id===idA)); assert(!near.some(r=>r.id===idB));
      // Origen WGS84 convertido tiene redondeo numérico: el límite se prueba también directamente en 25831.
      const {rows:[limit]} = await pool.query('SELECT ST_Distance(public_center,ST_SetSRID(ST_MakePoint(430250,4580250),25831)) d, ST_DWithin(public_center,ST_SetSRID(ST_MakePoint(430250,4580250),25831),500) included FROM notice WHERE id=$1',[idB]);
      assert.equal(limit.d,500); assert.equal(limit.included,true);
      assert(!(await search(q,499)).some(r=>r.id===idB));
      assert((await search(q,501)).some(r=>r.id===idB));
      const actualDistance = Number((await pool.query('SELECT ST_Distance(public_center,ST_Transform(ST_SetSRID(ST_MakePoint($1,$2),4326),25831)) d FROM notice WHERE id=$3',[q.longitude,q.latitude,idB])).rows[0].d);
      assert((await search(q,actualDistance)).some(r=>r.id===idB));
      assert(!(await search(q,actualDistance-0.001)).some(r=>r.id===idB));
      assert(!('private_revision' in near[0])); assert(!('private_updated_at' in near[0]));
      assert(!('position' in near[0])); assert(!('longitude' in near[0]));
    });
    await t.test('movimiento privado intracelda: respuestas completas idénticas; cambio público e idempotencia', async () => {
      const before = await store.readPublic(idB);
      const radii = await Promise.all([499,500,501].map(r=>search(q,r)));
      const revision = await store.replace(author,idB,{publicRevision:1,privateRevision:1},input(await position(430999,4580250)));
      assert.deepEqual(revision,{publicRevision:1,privateRevision:2});
      assert.deepEqual(await store.readPublic(idB),before);
      assert.deepEqual(await Promise.all([499,500,501].map(r=>search(q,r))),radii);
      const own = await store.readOwnPosition(author,idB); assert.equal(own.privateRevision,2);
      const movedInput = input(await position(431001,4580250));
      assert.deepEqual(await store.replace(author,idB,revision,movedInput),{publicRevision:2,privateRevision:3});
      const moved = await store.readPublic(idB);
      assert.notDeepEqual(moved!.center,before!.center); assert.equal(moved!.public_revision,2);
      assert.notEqual(moved!.public_updated_at,before!.public_updated_at); assert.equal(moved!.published_at,before!.published_at);
      const textInput = {...movedInput,description:"Descripción sintética con ' ; -- $1"};
      const updated = await store.replace(author,idB,{publicRevision:2,privateRevision:3},textInput);
      assert.deepEqual(updated,{publicRevision:3,privateRevision:3});
      const textPublic = await store.readPublic(idB), textPrivate = await store.readOwnPosition(author,idB);
      assert.deepEqual(await store.replace(author,idB,updated,textInput),updated);
      assert.deepEqual(await store.readPublic(idB),textPublic); assert.deepEqual(await store.readOwnPosition(author,idB),textPrivate);
      await assert.rejects(store.replace(author,idB,{publicRevision:2,privateRevision:3},movedInput),/desactualizada/);
    });
    await t.test('concurrencia sincronizada: revisión desactualizada exacta y estado final de la operación ganadora', async () => {
      // Casos separados: solo datos públicos, solo movimiento intracelda y cambio de celda.
      for (const mode of ['public','private','cell'] as const) {
        const original = input(await position(432101,4580250));
        const id = await store.create(author,original);
        const before = await store.readPublic(id), beforePrivate = await store.readOwnPosition(author,id);
        const drafts = await Promise.all([0,1].map(async index => ({...original,
          description:mode === 'private' ? original.description : `Ganador ${mode} ${index}`,
          position:mode === 'public' ? original.position : await position(mode === 'private' ? 432201+index*100 : 432601+index*500,4580250),
        })));
        const blocker = await pool.connect();
        let outcomes: Promise<PromiseSettledResult<Awaited<ReturnType<typeof store.replace>>>[]> | undefined;
        try {
          await blocker.query('BEGIN');
          await blocker.query('SELECT id FROM notice WHERE id=$1 FOR UPDATE',[id]);
          const backend = (await blocker.query('SELECT pg_backend_pid() pid')).rows[0].pid;
          // El agregador captura inmediatamente cualquier error, incluso antes de liberar la barrera.
          outcomes = Promise.allSettled(drafts.map(draft => store.replace(author,id,{publicRevision:1,privateRevision:1},draft)));
          const deadline = performance.now()+5000;
          let blocked = 0;
          while (performance.now() < deadline) {
            blocked = Number((await pool.query(`WITH RECURSIVE waiters AS (
              SELECT pid FROM pg_stat_activity WHERE $1::integer = ANY(pg_blocking_pids(pid))
              UNION SELECT a.pid FROM pg_stat_activity a JOIN waiters w ON w.pid = ANY(pg_blocking_pids(a.pid))
            ) SELECT count(DISTINCT pid)::int n FROM waiters`,[backend])).rows[0].n);
            if (blocked === 2) break;
            await new Promise(resolve => setTimeout(resolve,20));
          }
          assert.equal(blocked,2,'Deben solaparse ambas transacciones bloqueadas en el aviso.');
          // La liberación no depende del orden ni de una espera fija de las operaciones.
          await blocker.query('COMMIT');
        } finally {
          await blocker.query('ROLLBACK'); blocker.release();
          if (outcomes) await outcomes;
        }
        const results = await outcomes!;
        const winners = results.flatMap((result,index) => result.status === 'fulfilled' ? [index] : []);
        assert.equal(winners.length,1);
        const winner = winners[0], rejected = results[1-winner];
        assert.equal(rejected.status,'rejected');
        if (rejected.status !== 'rejected') throw new Error('Falta rechazo concurrente.');
        assert.equal(rejected.reason.constructor,Error);
        assert.equal(rejected.reason.message,'Revisión desactualizada.');
        const expected = {publicRevision:mode === 'private' ? 1 : 2,privateRevision:mode === 'public' ? 1 : 2};
        const success = results[winner]; assert.equal(success.status,'fulfilled');
        if (success.status === 'fulfilled') assert.deepEqual(success.value,expected);
        const after = await store.readPublic(id), own = await store.readOwnPosition(author,id);
        const dates = (await pool.query(`SELECT n.public_updated_at > $2::timestamptz public_later,
          p.private_updated_at > $3::timestamptz private_later FROM notice n JOIN private_location p ON p.notice_id=n.id WHERE n.id=$1`,
          [id,before!.public_updated_at,beforePrivate.privateUpdatedAt])).rows[0];
        assert.equal(after!.description,drafts[winner].description);
        assert.equal(own.longitude,drafts[winner].position.longitude); assert.equal(own.latitude,drafts[winner].position.latitude);
        assert.equal(after!.public_revision,expected.publicRevision); assert.equal(own.privateRevision,expected.privateRevision);
        assert.equal(after!.published_at,before!.published_at);
        if (mode === 'private') assert.deepEqual(after,before);
        else {
          assert.equal(dates.public_later,true); // Comparación PostgreSQL conserva microsegundos.
          assert.deepEqual(after!.event_source,before!.event_source);
        }
        if (mode === 'public') assert.deepEqual(own,beforePrivate);
        else assert.equal(dates.private_later,true);
        if (mode === 'cell') {
          const derived = (await pool.query('SELECT rastro_cell(ST_Transform(ST_SetSRID(ST_MakePoint($1,$2),4326),25831)) cell',
            [drafts[winner].position.longitude,drafts[winner].position.latitude])).rows[0].cell;
          assert.deepEqual([after!.cell_x,after!.cell_y],derived);
          assert.notDeepEqual(after!.center,before!.center);
        } else { assert.deepEqual(after!.center,before!.center); assert.deepEqual(after!.cell,before!.cell); }
        // Volver a presentar las versiones originales tampoco puede sobreescribir al ganador.
        await assert.rejects(store.replace(author,id,{publicRevision:1,privateRevision:1},drafts[1-winner]),{message:'Revisión desactualizada.'});
        assert.deepEqual(await store.readPublic(id),after); assert.deepEqual(await store.readOwnPosition(author,id),own);
      }
    });
    await t.test('fallos tardíos: rollback de las tres tablas y de ambas revisiones',async () => {
      const beforeCounts = await counts();
      await pool.query(`CREATE FUNCTION ras002_fail() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'synthetic failure'; END $$;
        CREATE TRIGGER ras002_fail_insert BEFORE INSERT ON private_location FOR EACH ROW EXECUTE FUNCTION ras002_fail();`);
      try { await assert.rejects(store.create(author,input(a))); assert.deepEqual(await counts(),beforeCounts); }
      finally { await pool.query('DROP TRIGGER ras002_fail_insert ON private_location; DROP FUNCTION ras002_fail()'); }
      const before = await store.readPublic(idB), own = await store.readOwnPosition(author,idB);
      await pool.query(`CREATE FUNCTION ras002_fail() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'synthetic failure'; END $$;
        CREATE TRIGGER ras002_fail_update BEFORE UPDATE ON notice FOR EACH ROW EXECUTE FUNCTION ras002_fail();`);
      try {
        await assert.rejects(store.replace(author,idB,{publicRevision:before!.public_revision as number,privateRevision:own.privateRevision},{...input(a),description:'Debe revertir'}));
        assert.deepEqual(await store.readPublic(idB),before); assert.deepEqual(await store.readOwnPosition(author,idB),own);
      } finally { await pool.query('DROP TRIGGER ras002_fail_update ON notice; DROP FUNCTION ras002_fail()'); }
    });
  } finally { await pool.end(); }
});
