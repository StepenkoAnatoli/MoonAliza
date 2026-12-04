// docs/specification/managed-provider.md, Runtime lifecycle: the controller rejects overlapping runtime, home and model
// directories (RUNTIME_STORAGE_OVERLAP) before it creates or launches anything. A folder whose name only begins with
// ".." (runtime/..home) is inside its parent: path.relative gives "..home", which is not ".." and does not start with
// ".." and a separator. These need no helper process, so they run the real check on Linux and on Windows.
import { lstat, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, posix, win32 } from 'node:path';
import { afterEach, expect, test } from 'vitest';
import type { InferenceLease } from '../src/engine/scheduler';
import { hashFile } from '../src/models/artifact-files';
import { ManagedOllamaRuntime } from '../src/models/managed-ollama';

const roots: string[] = [];
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });
const lease = (): InferenceLease => ({ token: { epoch: 'overlap', generation: 1 }, signal: new AbortController().signal, assertCurrent() {}, heartbeat() {} });
const exists = (path: string) => lstat(path).then(() => true, () => false);

/**
 * Starts a controller on a one-file runtime at <root>/rt with the home and model folders `place` picks. The helper does
 * not exist, so a start that passes the overlap check fails at launch (spawn ENOENT on Windows, WINDOWS_REQUIRED
 * elsewhere) as RUNTIME_STARTUP_FAILED; nothing is ever launched.
 */
async function start(place: (root: string, runtime: string) => { home: string; models: string }) {
  const root = await mkdtemp(join(tmpdir(), 'moonaliza-overlap-')); roots.push(root);
  const directory = join(root, 'rt'); await mkdir(directory);
  await writeFile(join(directory, 'ollama.exe'), 'runtime bytes, never launched');
  const files = [{ path: 'ollama.exe', ...await hashFile(join(directory, 'ollama.exe'), 1024) }];
  const { home, models } = place(root, directory);
  const owner = new ManagedOllamaRuntime(join(root, 'missing', 'MoonAlizaHost.exe'));
  const error = await owner.start({ directory, executable: 'ollama.exe', version: 'v', homeDirectory: home, modelsDirectory: models, files }, lease()).then(() => null, (e: Error) => e);
  return { error: error?.message, homeCreated: await exists(home), modelsCreated: await exists(models) };
}

test('path.relative names a child folder called "..home" as "..home" on both platforms, and a sibling as ".." plus a separator', () => {
  expect(posix.relative('/s/rt', '/s/rt/..home')).toBe('..home');
  expect(win32.relative('c:\\s\\rt', 'c:\\s\\rt\\..home')).toBe('..home');
  expect(posix.relative('/s/rt', '/s/..rt-home')).toBe('../..rt-home');
  expect(win32.relative('c:\\s\\rt', 'c:\\s\\..rt-home')).toBe('..\\..rt-home');
});

test.each([
  ['a home folder named "..home" inside the runtime folder', (root: string, rt: string) => ({ home: join(rt, '..home'), models: join(root, 'models') })],
  ['a model folder named "..models" inside the runtime folder', (root: string, rt: string) => ({ home: join(root, 'home'), models: join(rt, '..models') })],
  ['a model folder named "..models" inside the home folder', (root: string) => ({ home: join(root, 'home'), models: join(root, 'home', '..models') })],
  ['a home folder inside the runtime folder', (root: string, rt: string) => ({ home: join(rt, 'home'), models: join(root, 'models') })],
  ['a model folder inside the home folder', (root: string) => ({ home: join(root, 'home'), models: join(root, 'home', 'models') })],
])('%s is RUNTIME_STORAGE_OVERLAP and creates nothing', async (_name, place) => {
  expect(await start(place)).toEqual({ error: 'RUNTIME_STORAGE_OVERLAP', homeCreated: false, modelsCreated: false });
});

test.each([
  ['the home folder is the runtime folder', (root: string, rt: string) => ({ home: rt, models: join(root, 'models') })],
  ['the runtime folder is inside the home folder', (root: string) => ({ home: root, models: join(root, 'models') })],
])('%s is RUNTIME_STORAGE_OVERLAP', async (_name, place) => {
  const result = await start(place);
  expect(result.error).toBe('RUNTIME_STORAGE_OVERLAP'); expect(result.modelsCreated).toBe(false);
});

test.each([
  ['disjoint sibling folders', (root: string) => ({ home: join(root, 'home'), models: join(root, 'models') })],
  ['sibling folders whose names begin with ".."', (root: string) => ({ home: join(root, '..rt-home'), models: join(root, '..rt-models') })],
])('%s pass the check and reach launch', async (_name, place) => {
  expect(await start(place)).toEqual({ error: 'RUNTIME_STARTUP_FAILED', homeCreated: true, modelsCreated: true });
});
