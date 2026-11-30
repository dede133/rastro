import { randomBytes } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';

const example = (await readFile(new URL('../.env.example', import.meta.url), 'utf8')).replace(/\r\n/g, '\n');
const contents = example.replace(/^POSTGRES_PASSWORD=$/m, `POSTGRES_PASSWORD=${randomBytes(24).toString('hex')}`);
try {
  await writeFile(new URL('../.env', import.meta.url), contents, { flag: 'wx', mode: 0o600 });
  console.log('.env creado con contraseña local aleatoria; no se muestra ni se añade a Git.');
} catch (error) {
  if (error.code !== 'EEXIST') throw error;
  console.log('.env ya existe; se conserva sin cambios.');
}
