import 'server-only';
import { access, lstat, mkdir, readlink, realpath } from 'node:fs/promises';
import { constants } from 'node:fs';
import path from 'node:path';
import { getNextDistDir } from '../config/build.ts';

function isInside(directory: string, target: string): boolean {
  const relative = path.relative(directory, target);
  return relative === '' || (!relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative));
}

function assertPrivate(target: string, reserved: string[]): void {
  if (reserved.some(directory => isInside(directory, target) || isInside(target, directory))) {
    throw new Error('El almacenamiento privado debe estar separado de public y de los directorios de compilación.');
  }
}

// Resolve missing suffixes without creating them. lstat/readlink also handles a
// dangling directory link whose destination has not been created yet.
async function resolveDestination(target: string, depth = 0): Promise<string> {
  if (depth > 64) throw new Error('No se pudo resolver el destino del almacenamiento privado.');
  try {
    return await realpath(/* turbopackIgnore: true */ target);
  } catch (error) {
    if (!(error instanceof Error) || !('code' in error) || error.code !== 'ENOENT') throw error;
  }
  const info = await lstat(/* turbopackIgnore: true */ target).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error;
    return undefined;
  });
  if (info?.isSymbolicLink()) {
    const link = await readlink(/* turbopackIgnore: true */ target);
    return resolveDestination(path.resolve(path.dirname(target), link), depth + 1);
  }
  const parent = path.dirname(target);
  if (parent === target) throw new Error('No se pudo resolver el destino del almacenamiento privado.');
  return path.join(await resolveDestination(parent, depth + 1), path.basename(target));
}

export async function preparePrivateImagesDirectory({create=true}:{create?:boolean}={}): Promise<string> {
  const target = path.resolve(/* turbopackIgnore: true */ process.env.PRIVATE_IMAGES_DIR ?? 'data/private/images');
  const reserved = [...new Set(['public', '.next', 'out', getNextDistDir()].map(directory => path.resolve(/* turbopackIgnore: true */ directory)))];
  assertPrivate(target, reserved);
  const actualReserved = await Promise.all(reserved.map(directory => resolveDestination(directory)));
  const destination = await resolveDestination(target);
  assertPrivate(destination, [...reserved, ...actualReserved]);
  if(!create)return destination;
  // Validation precedes every mkdir, including when the requested suffix is absent.
  await mkdir(/* turbopackIgnore: true */ destination, { recursive: true, mode: 0o700 });
  const actual = await realpath(/* turbopackIgnore: true */ destination);
  assertPrivate(actual, [...reserved, ...await Promise.all(reserved.map(directory => resolveDestination(directory)))]);
  await access(actual, constants.W_OK);
  return actual;
}
