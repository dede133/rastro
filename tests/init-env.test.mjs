import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp,readFile,writeFile,rm,rmdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parseEnv } from 'node:util';
import { initializeEnvironment } from '../scripts/init-env.mjs';
test('env:init conserva credenciales, genera solo el secreto ausente y es idempotente',async()=>{
  const root=await mkdtemp(path.join(tmpdir(),'rastro-env-'));
  try {
    const target=path.join(root,'.env');
    const prior='POSTGRES_PASSWORD=synthetic-db-password\nGOOGLE_CLIENT_ID=synthetic-id\nGOOGLE_CLIENT_SECRET=synthetic-google-secret\n';
    await writeFile(target,prior);assert.equal(await initializeEnvironment(target),'updated');
    const content=await readFile(target,'utf8'),env=parseEnv(content);
    assert(content.startsWith(prior));assert(env.BETTER_AUTH_SECRET.length>=32);
    assert.equal(env.GOOGLE_CLIENT_SECRET,'synthetic-google-secret');
    assert.equal(await initializeEnvironment(target),'unchanged');assert.equal(await readFile(target,'utf8'),content);
    await writeFile(target,prior+'BETTER_AUTH_SECRET=synthetic-existing-secret-preserved\n');
    await initializeEnvironment(target);assert.equal(parseEnv(await readFile(target,'utf8')).BETTER_AUTH_SECRET,'synthetic-existing-secret-preserved');
    await writeFile(target,prior+'BETTER_AUTH_SECRET=\n');await initializeEnvironment(target);
    assert(parseEnv(await readFile(target,'utf8')).BETTER_AUTH_SECRET.length>=32);
    const fresh=path.join(root,'fresh.env');assert.equal(await initializeEnvironment(fresh),'created');
    const a=parseEnv(await readFile(fresh,'utf8'));assert(a.POSTGRES_PASSWORD && a.BETTER_AUTH_SECRET);
    assert.notEqual(a.BETTER_AUTH_SECRET,env.BETTER_AUTH_SECRET);
  } finally { assert(path.resolve(root).startsWith(path.resolve(tmpdir())+path.sep));await rm(root,{recursive:true}); }
});

test('env:init completa secretos vacíos con espacios sin alterar las otras variables',async t=>{
  const root=await mkdtemp(path.join(tmpdir(),'rastro-env-spaces-'));
  const target=path.join(root,'.env');
  const forms=['BETTER_AUTH_SECRET =','  BETTER_AUTH_SECRET=', '\texport BETTER_AUTH_SECRET \t=  # vacío',
    ' BETTER_AUTH_SECRET = ""',' BETTER_AUTH_SECRET = \'\'',
    'BETTER_AUTH_SECRET=synthetic-overridden\n  BETTER_AUTH_SECRET ='];
  try {
    for (const [index,assignment] of forms.entries()) await t.test(`asignación vacía ${index+1}`,async()=>{
      const prior=['# Comentario conservado','POSTGRES_PASSWORD="synthetic-db-password"',
        'BETTER_AUTH_URL=http://localhost:3000','GOOGLE_CLIENT_ID=synthetic-id',
        'GOOGLE_CLIENT_SECRET=synthetic-google-secret',
        'EXTRA="texto\nBETTER_AUTH_SECRET=\nconservado"',assignment,'KEEP=synthetic-tail',''].join('\r\n');
      const previous=parseEnv(prior);
      await writeFile(target,prior);
      assert.equal(await initializeEnvironment(target),'updated');
      const content=await readFile(target,'utf8'),current=parseEnv(content);
      assert(current.BETTER_AUTH_SECRET.length>=32,'Debe generar un secreto sin mostrarlo.');
      assert(content.startsWith(prior),'Conservar el contenido anterior, incluidos comentarios.');
      for (const [key,value] of Object.entries(previous)) if (key !== 'BETTER_AUTH_SECRET') {
        assert(current[key] === value,`Variable conservada: ${key}`);
      }
      assert.equal(await initializeEnvironment(target),'unchanged');
      assert((await readFile(target,'utf8')) === content,'La segunda ejecución debe conservar el archivo.');
    });
    for (const prefix of ['BETTER_AUTH_SECRET = ', '  export BETTER_AUTH_SECRET\t= ']) {
      const prior='BETTER_AUTH_URL=http://localhost:3000\nGOOGLE_CLIENT_ID=synthetic-id\nGOOGLE_CLIENT_SECRET=synthetic-only\n'
        +prefix+'"synthetic-existing-valid-secret-at-least-32" # conservar\n';
      await writeFile(target,prior);
      assert.equal(await initializeEnvironment(target),'unchanged');
      assert((await readFile(target,'utf8')) === prior,'Conservar el secreto válido y el contenido exacto.');
    }
  } finally {
    await rm(target,{force:true});
    await rmdir(root);
  }
});
