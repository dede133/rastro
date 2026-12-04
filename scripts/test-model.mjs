import { spawnSync } from 'node:child_process';
import { randomBytes, createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
import path from 'node:path';
import { waitForSql } from './lib/sql-readiness.ts';

const root = path.resolve(import.meta.dirname, '..');
const modes = {
  "--suggestion-ratings": {label:"valoraciones privadas RAS-007",prefix:"rastro-ras004-test-",compose:"compose.notices-test.yaml",test:"tests/suggestion-ratings.integration.test.ts",app:true,persist:true,inContainer:false},
  "--suggestion-reads": {label:"consulta privada RAS-007",prefix:"rastro-ras004-test-",compose:"compose.notices-test.yaml",test:"tests/suggestion-reads.integration.test.ts",app:true,persist:false,inContainer:false},
  "--suggestions": {
    "label": "motor transaccional RAS-007",
    "prefix": "rastro-ras002-test-",
    "compose": "compose.model-test.yaml",
    "test": "tests/suggestions.integration.test.ts",
    "app": false,
    "persist": true,
    "inContainer": false
  },
  "model": {
    "label": "modelo",
    "prefix": "rastro-ras002-test-",
    "compose": "compose.model-test.yaml",
    "test": "tests/model.integration.test.ts",
    "app": false,
    "persist": true,
    "inContainer": false
  },
  "--auth": {
    "label": "autenticación",
    "prefix": "rastro-ras003-test-",
    "compose": "compose.auth-test.yaml",
    "test": "tests/auth.integration.test.ts",
    "app": true,
    "persist": true,
    "inContainer": false
  },
  "--notices": {
    "label": "avisos",
    "prefix": "rastro-ras004-test-",
    "compose": "compose.notices-test.yaml",
    "test": "tests/notices.integration.test.ts",
    "app": true,
    "persist": true,
    "inContainer": false
  },
  "--sightings": {
    "label": "avistamientos",
    "prefix": "rastro-ras004-test-",
    "compose": "compose.notices-test.yaml",
    "test": "tests/sightings.integration.test.ts",
    "app": true,
    "persist": true,
    "inContainer": false
  },
  "--sighting-edit": {
    "label": "edicion de avistamientos RF07",
    "prefix": "rastro-ras004-test-",
    "compose": "compose.notices-test.yaml",
    "test": "tests/sighting-edit.integration.test.ts",
    "app": true,
    "persist": true,
    "inContainer": false
  },
  "--search": {
    "label": "consulta publica RAS-006",
    "prefix": "rastro-ras004-test-",
    "compose": "compose.notices-test.yaml",
    "test": "tests/search.integration.test.ts",
    "app": true,
    "persist": false,
    "inContainer": false
  },
  "--cases": {
    "label": "edicion y cierre",
    "prefix": "rastro-ras004-test-",
    "compose": "compose.notices-test.yaml",
    "test": "tests/cases.integration.test.ts",
    "app": true,
    "persist": true,
    "inContainer": false
  },
  "--maps": {
    "label": "mapas",
    "prefix": "rastro-ras004-test-",
    "compose": "compose.notices-test.yaml",
    "test": "tests/maps.integration.test.ts",
    "app": true,
    "persist": false,
    "inContainer": false
  },
  "--photos-browser": {
    "label": "fotografías en navegador",
    "prefix": "rastro-ras004-test-",
    "compose": "compose.notices-test.yaml",
    "test": "tests/photos.browser.integration.test.ts",
    "app": true,
    "persist": true,
    "inContainer": false
  },
  "--photos-http": {
    "label": "desconexión HTTP real de fotografías",
    "prefix": "rastro-ras004-test-",
    "compose": "compose.notices-test.yaml",
    "test": "tests/photos.http.integration.test.ts",
    "app": true,
    "persist": false,
    "inContainer": true
  },
  "--photos": {
    "label": "fotografías",
    "prefix": "rastro-ras004-test-",
    "compose": "compose.notices-test.yaml",
    "test": "tests/photos.integration.test.ts",
    "app": true,
    "persist": false,
    "inContainer": true
  },
  "--photo-edit": {
    "label": "CU04 fotografia en edicion",
    "prefix": "rastro-ras004-test-",
    "compose": "compose.notices-test.yaml",
    "test": "tests/photo-edit.integration.test.ts",
    "app": true,
    "persist": false,
    "inContainer": true
  },
  "--quotas": {
    "label": "cuotas",
    "prefix": "rastro-ras004-test-",
    "compose": "compose.quotas-test.yaml",
    "test": "tests/quotas.integration.test.ts",
    "app": true,
    "persist": false,
    "inContainer": true
  }
};
const option = process.argv[2] ?? 'model';
const mode = Object.hasOwn(modes, option) ? modes[option] : undefined;
if (!mode || process.argv.length > 3) throw new Error('Modo de pruebas no válido: '+Object.keys(modes).join(', '));
const hasApp = mode.app;
const project = mode.prefix + randomBytes(6).toString('hex');
const password = randomBytes(32).toString('hex');
const env = {...process.env, RAS002_TEST_PASSWORD:password, RAS002_TEST_PROJECT:project,RAS003_TEST_SECRET:randomBytes(32).toString('base64url')};
const args = ['compose','-f',mode.compose,'-p',project];
function run(command, parameters, overrides = {}) {
  const result = spawnSync(command,parameters,{cwd:root,env:{...env,...overrides},encoding:'utf8',windowsHide:true,timeout:240000,maxBuffer:8*1024*1024});
  if (result.error || result.status !== 0) throw new Error(`${command} falló (${result.status}).\n${result.stdout}\n${result.stderr}`,{cause:result.error});
  return result.stdout.trim();
}
const compose = (...parameters) => run('docker',[...args,...parameters]);
async function envHash() {
  try { return createHash('sha256').update(await readFile(path.join(root,'.env'))).digest('hex'); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}
const beforeEnv = await envHash();
const originalContainers = run('docker',['ps','-aq']).split(/\s+/).filter(Boolean);
const originalVolumes = run('docker',['volume','ls','-q']).split(/\s+/).filter(Boolean);
function containerIdentities() {
  if (!originalContainers.length) return [];
  return run('docker',['inspect','--format','{{.Id}} {{.Name}} {{json .Mounts}}',...originalContainers]).split('\n').map(line => {
    const [,id,name,mounts] = line.match(/^(\S+) (\S+) (.*)$/);
    return {id,name,mounts:JSON.parse(mounts).sort((a,b) => a.Destination.localeCompare(b.Destination))};
  });
}
function volumeIdentities() {
  return originalVolumes.length ? run('docker',['volume','inspect','--format','{{.Name}} {{.CreatedAt}} {{json .Labels}}',...originalVolumes]) : '';
}
const identities = containerIdentities(), volumes = volumeIdentities();
assert.equal(run('docker',['ps','-aq','--filter',`label=com.docker.compose.project=${project}`]),'');
assert.equal(run('docker',['volume','ls','-q','--filter',`label=com.docker.compose.project=${project}`]),'');
console.log(`Proyecto aislado: ${project}`);
let created = false;
let phase = 'arranque Docker';
try {
  created = true;
  console.log('Arrancando PostgreSQL/PostGIS aislado...');
  compose('up','-d','--wait','--wait-timeout','90');
  const container = compose('ps','-q','db');
  assert.equal(run('docker',['inspect','--format','{{ index .Config.Labels "com.docker.compose.project" }}',container]),project);
  const mount = JSON.parse(run('docker',['inspect','--format','{{json .Mounts}}',container]));
  assert.equal(mount.length,1); assert.equal(mount[0].Name,project+'_postgres_data');
  const databaseEnv = () => ({PGHOST:'127.0.0.1',PGPORT:compose('port','db','5432').split(':').at(-1),
    PGUSER:'rastro_test',PGDATABASE:'rastro_ras002_test',POSTGRES_PASSWORD:password,
    ...(hasApp ? {RAS003_HTTP_URL:`http://${compose('port','app','3000')}`} : {})});
  const ready = async () => {
    phase = 'disponibilidad SQL de la base aislada';
    const target = databaseEnv();
    const result = await waitForSql({host:target.PGHOST,port:Number(target.PGPORT),user:target.PGUSER,database:target.PGDATABASE,password});
    console.log(`SQL disponible: ${result.database}; intentos: ${result.attempts}.`);
  };
  await ready();
  phase = 'pruebas de integración (cada subprueba identifica migración o dominio)';
  if (mode.inContainer) console.log(compose('exec','-T','-e',`RAS002_TEST_PROJECT=${project}`,'app','node','--conditions=react-server','--test',mode.test));
  else console.log(run(process.execPath,['--conditions=react-server','--test',mode.test],databaseEnv()));
  if(option==='--photos'){
    console.log('Recreando contenedores para comprobar fotografías en el volumen privado...');
    compose('down');compose('up','-d','--wait','--wait-timeout','90');await ready();
    console.log(compose('exec','-T','-e',`RAS002_TEST_PROJECT=${project}`,'app','node','--conditions=react-server','tests/photos.persistence.ts'));
  }
  // Mapas/cuotas no repiten las comprobaciones de persistencia del dominio.
  if (mode.persist) {
    const snapshot = () => run(process.execPath,['--conditions=react-server','tests/model.snapshot.ts'],databaseEnv());
    phase = 'migración repetida y captura de persistencia';
    const before = snapshot();
    console.log('Recreando únicamente los contenedores de prueba y conservando su volumen...');
    phase = 'recreación Docker aislada';
    compose('down'); compose('up','-d','--wait','--wait-timeout','90');
    await ready();
    phase = 'migración repetida y comparación de persistencia';
    assert.equal(snapshot(),before);
    console.log('Persistencia: contenido de las tablas comprobadas idéntico tras recreación y migración repetida.');
  }
} catch (error) {
  throw new Error(`${mode.label}: fallo en ${phase}. ${error.message}`);
} finally {
  if (created) {
    // Volver a comprobar identidad antes de permitir la limpieza destructiva del proyecto efímero.
    const names = run('docker',['volume','ls','-q','--filter',`label=com.docker.compose.project=${project}`]).split(/\s+/).filter(Boolean);
    for (const name of names) assert([project+'_postgres_data',...(hasApp ? [project+'_private_images'] : [])].includes(name));
    compose('down','--volumes',...(hasApp ? ['--rmi','local'] : []));
    assert.equal(run('docker',['volume','ls','-q','--filter',`label=com.docker.compose.project=${project}`]),'');
    assert.equal(run('docker',['ps','-aq','--filter',`label=com.docker.compose.project=${project}`]),'');
    assert.equal(run('docker',['network','ls','-q','--filter',`label=com.docker.compose.project=${project}`]),'');
  }
  assert.equal(await envHash(),beforeEnv);
  assert.deepEqual(containerIdentities(),identities);
  assert.equal(volumeIdentities(),volumes);
  console.log('Limpieza aislada comprobada; .env, contenedores y volúmenes preexistentes conservados.');
}
