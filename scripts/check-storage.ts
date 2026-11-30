import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { preparePrivateImagesDirectory } from '../src/server/storage.ts';

const mode = process.argv[2];
if (mode && !['--seed', '--verify'].includes(mode)) {
  console.error('Uso: npm run check:storage -- [--seed|--verify]');
  process.exit(1);
}
try {
  const directory = await preparePrivateImagesDirectory();
  const probe = path.join(directory, '.ras001-storage-probe');
  if (mode === '--seed') await writeFile(probe, 'ras001-private-storage', { mode: 0o600 });
  if (mode === '--verify' && await readFile(probe, 'utf8') !== 'ras001-private-storage') throw new Error('Dato ausente.');
  console.log(JSON.stringify({ privateStorage: 'ok', probe: mode ?? 'not-requested' }));
} catch {
  console.error('Comprobación de almacenamiento fallida: se necesita un directorio privado escribible, separado de public y de la compilación.');
  process.exitCode = 1;
}
