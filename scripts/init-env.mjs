import { randomBytes } from 'node:crypto';
import { readFile,writeFile } from 'node:fs/promises';
import { parseEnv } from 'node:util';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export async function initializeEnvironment(target = new URL('../.env',import.meta.url), example = new URL('../.env.example',import.meta.url)) {
  const template=(await readFile(example,'utf8')).replace(/\r\n/g,'\n');
  try {
    const content=template.replace(/^POSTGRES_PASSWORD=$/m,`POSTGRES_PASSWORD=${randomBytes(24).toString('hex')}`)
      .replace(/^BETTER_AUTH_SECRET=$/m,`BETTER_AUTH_SECRET=${randomBytes(32).toString('base64url')}`);
    await writeFile(target,content,{flag:'wx',mode:0o600});return 'created';
  } catch (error) { if (error.code !== 'EEXIST') throw error; }
  let content=await readFile(target,'utf8');
  const previous=parseEnv(content),defaults={BETTER_AUTH_URL:'http://localhost:3000',GOOGLE_CLIENT_ID:'',GOOGLE_CLIENT_SECRET:''};
  for (const [key,value] of Object.entries(defaults)) if (!(key in previous)) content+=`${content.endsWith('\n') ? '' : '\n'}${key}=${value}\n`;
  if (!previous.BETTER_AUTH_SECRET) {
    // parseEnv reconoce espacios, export y comillas. Una asignación final prevalece
    // sobre las vacías sin reescribir comentarios ni otras variables multilínea.
    content+=`${content.endsWith('\n') ? '' : '\n'}BETTER_AUTH_SECRET=${randomBytes(32).toString('base64url')}\n`;
  }
  if (content !== await readFile(target,'utf8')) { await writeFile(target,content,{mode:0o600});return 'updated'; }
  return 'unchanged';
}
if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const result=await initializeEnvironment();
  console.log(result === 'unchanged' ? '.env conservado sin cambios.' : '.env preparado; credenciales existentes conservadas y secreto local generado sin mostrarlo.');
}
