import assert from 'node:assert/strict';
import { access, mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { preparePrivateImagesDirectory } from '../src/server/storage.ts';

async function workspace(run: (root: string) => Promise<void>): Promise<void> {
  const previous = { cwd: process.cwd(), images: process.env.PRIVATE_IMAGES_DIR, dist: process.env.NEXT_DIST_DIR };
  const temporaryParent = await realpath(os.tmpdir());
  const root = await mkdtemp(path.join(temporaryParent, 'rastro-storage-'));
  process.chdir(root);
  process.env.NEXT_DIST_DIR = 'custom-build';
  delete process.env.PRIVATE_IMAGES_DIR;
  try { await run(root); } finally {
    process.chdir(previous.cwd);
    for (const [name, value] of [['PRIVATE_IMAGES_DIR', previous.images], ['NEXT_DIST_DIR', previous.dist]]) {
      if (value === undefined) delete process.env[name!];
      else process.env[name!] = value;
    }
    // Only the unique directory created above may be removed recursively.
    assert.equal(path.dirname(root), temporaryParent);
    assert(path.basename(root).startsWith('rastro-storage-'));
    await rm(root, { recursive: true, force: true });
  }
}

async function rejectWithoutWriting(target: string): Promise<void> {
  process.env.PRIVATE_IMAGES_DIR = target;
  const before = await readdir(process.cwd(), { recursive: true });
  await assert.rejects(async () => {
    const directory = await preparePrivateImagesDirectory();
    await writeFile(path.join(directory, 'privacy-probe.txt'), 'must-not-be-written');
  }, /almacenamiento/);
  assert.deepEqual(await readdir(process.cwd(), { recursive: true }), before);
}

test('rechaza public, .next/static, out, distDir personalizado y rutas normalizadas antes de escribir', async () => {
  await workspace(async () => {
    for (const target of ['public', 'public/images/new', '.next/static/ras001', '.next', 'out/images', 'custom-build/static/new', 'custom-build', 'data/../public/images', 'public/../.next/static/new', '.']) {
      await rejectWithoutWriting(target);
    }
    await assert.rejects(access('public'), { code: 'ENOENT' });
    await assert.rejects(access('.next'), { code: 'ENOENT' });
    await assert.rejects(access('custom-build'), { code: 'ENOENT' });
  });
});

test('rechaza destinos públicos reales a través de enlaces o junctions, con sufijos inexistentes', async () => {
  await workspace(async root => {
    for (const [directory, alias] of [['public', 'public-link'], ['.next/static', 'next-link'], ['custom-build/static', 'custom-link']]) {
      const destination = path.join(root, directory);
      await mkdir(destination, { recursive: true });
      await symlink(destination, path.join(root, alias), process.platform === 'win32' ? 'junction' : 'dir');
      await rejectWithoutWriting(path.join(alias, 'not-created', 'images'));
    }
  });
});

test('reserva cualquier salida personalizada normalizada, también anidada o absoluta', async () => {
  await workspace(async root => {
    for (const dist of ['build-output', 'artifacts/next', './build/../compiled-site', path.join(root, 'absolute-build')]) {
      process.env.NEXT_DIST_DIR = dist;
      await rejectWithoutWriting(path.join(dist, 'static/new/images'));
    }
  });
});

test('rechaza enlaces cuyo destino público todavía no existe', async () => {
  await workspace(async root => {
    await symlink(path.join(root, 'public/not-created'), path.join(root, 'dangling'), process.platform === 'win32' ? 'junction' : 'dir');
    await rejectWithoutWriting('dangling/images');
    await assert.rejects(access('public'), { code: 'ENOENT' });
  });
});

test('rechaza almacenamiento bajo el destino real de un public o distDir enlazado', async () => {
  for (const reserved of ['public', '.next', 'custom-build']) {
    await workspace(async root => {
      await mkdir('otherwise-private');
      await symlink(path.join(root, 'otherwise-private'), path.join(root, reserved), process.platform === 'win32' ? 'junction' : 'dir');
      await rejectWithoutWriting('otherwise-private/new/images');
    });
  }
});

test('acepta la ruta privada por defecto y nombres que solo comparten prefijo', async () => {
  await workspace(async () => {
    const defaultDirectory = await preparePrivateImagesDirectory();
    assert.equal(defaultDirectory, await realpath('data/private/images'));
    for (const target of ['data/private/images', 'public-private', '.next-private', 'out-private', 'custom-build-private', 'public/../private-images']) {
      process.env.PRIVATE_IMAGES_DIR = target;
      const directory = await preparePrivateImagesDirectory();
      await writeFile(path.join(directory, 'probe'), 'private-storage-ok');
      assert.equal(await readFile(path.join(directory, 'probe'), 'utf8'), 'private-storage-ok');
    }
  });
});

test('acepta un enlace a almacenamiento privado válido', async () => {
  await workspace(async root => {
    await mkdir('private-target');
    await symlink(path.join(root, 'private-target'), path.join(root, 'private-link'), process.platform === 'win32' ? 'junction' : 'dir');
    process.env.PRIVATE_IMAGES_DIR = 'private-link/images';
    const directory = await preparePrivateImagesDirectory();
    assert.equal(directory, await realpath('private-target/images'));
    await writeFile(path.join(directory, 'probe'), 'valid-private-link');
    assert.equal(await readFile(path.join(directory, 'probe'), 'utf8'), 'valid-private-link');
  });
});
