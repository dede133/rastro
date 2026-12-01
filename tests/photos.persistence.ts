import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { Pool } from 'pg';
if(!/^rastro-ras004-test-[a-f0-9]{12}$/.test(process.env.RAS002_TEST_PROJECT??'')||process.env.PGHOST!=='db'||process.env.PGDATABASE!=='rastro_ras002_test')throw new Error('Contenedor/base aislados obligatorios.');
const pool=new Pool({password:process.env.POSTGRES_PASSWORD});
try{
  const rows=JSON.parse(await readFile(path.join(process.env.PRIVATE_IMAGES_DIR!,'.photos-persistence.json'),'utf8')) as {id:string;key:string;hash:string}[];assert(rows.length>0);
  for(const row of rows){assert.equal((await pool.query('SELECT storage_key FROM notice_photo WHERE notice_id=$1',[row.id])).rows[0].storage_key,row.key);assert.equal(createHash('sha256').update(await readFile(path.join(process.env.PRIVATE_IMAGES_DIR!,'photos',row.key+'.webp'))).digest('hex'),row.hash);}
  console.log('Fotografías y referencias conservadas tras recrear contenedores.');
}finally{await pool.end();}
