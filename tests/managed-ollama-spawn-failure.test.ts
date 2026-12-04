// docs/specification/managed-provider.md, Runtime lifecycle: an unknown or failed terminal state of the owned process
// permanently faults the controller, and the scheduler keeps admission closed when Stop cannot be confirmed. A launch
// that fails before any helper process exists (spawn ENOENT, or a refusal before spawning) ran nothing, so it is a
// failed start (RUNTIME_STARTUP_FAILED, with the launch error as its cause), not an unconfirmed Stop: the next lease,
// maintenance and shutdown still work. A helper process that did exist and whose Stop is unconfirmed still faults.
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, test } from 'vitest';
import { InferenceScheduler } from '../src/engine/scheduler';
import { hashFile } from '../src/models/artifact-files';
import { ManagedOllamaRuntime } from '../src/models/managed-ollama';
import { FAKE_HELPER_SKIP, fakeHelper, restorePlatform, stubWin32, windows } from './fixtures/fake-helper';

const require = createRequire(import.meta.url);
const childProcess = require('node:child_process') as { spawn: (...args: unknown[]) => { pid?: number } };
const originalSpawn = childProcess.spawn;
const roots: string[] = [];
afterEach(async () => {
  childProcess.spawn = originalSpawn; syncBuiltinESMExports(); restorePlatform();
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

/** A one-file runtime (never launched) owned by a controller and scheduler that use `helper`; spawns are recorded. */
async function fixture(helper: (root: string) => Promise<string> | string, executable = 'ollama.exe') {
  const root = await mkdtemp(join(tmpdir(), 'moonaliza-spawn-failure-')); roots.push(root);
  const directory = join(root, 'runtime'); await mkdir(directory);
  await writeFile(join(directory, executable), 'runtime bytes, never launched');
  const files = [{ path: executable, ...await hashFile(join(directory, executable), 1024) }];
  const installation = { directory, executable, version: 'v', homeDirectory: join(root, 'home'), modelsDirectory: join(root, 'models'), files };
  const owner = new ManagedOllamaRuntime(await helper(root));
  const scheduler = new InferenceScheduler({ stopRuntime: async () => { await owner.stop(); } });
  const spawned: Array<{ pid: number | undefined }> = [];
  childProcess.spawn = (...args: unknown[]) => { const child = originalSpawn(...args); spawned.push({ pid: child.pid }); return child; };
  syncBuiltinESMExports();
  return { installation, owner, scheduler, spawned };
}
type Link = { message: string; code?: string };
const chain = (error: unknown) => {
  const links: Link[] = [];
  for (let e = error as (Error & { code?: string }) | undefined; e; e = e.cause as (Error & { code?: string }) | undefined) links.push(e.code ? { message: e.message, code: e.code } : { message: e.message });
  return links;
};
const settle = <T>(promise: Promise<T>) => promise.then(value => ({ ok: true as const, value }), (error: unknown) => ({ ok: false as const, error: chain(error) }));

/** A failed start, then the next lease, maintenance, a later lease and shutdown on the same scheduler. */
async function sequence(f: Awaited<ReturnType<typeof fixture>>) {
  const first = await settle(f.scheduler.run(lease => f.owner.start(f.installation, lease)));
  const next = await settle(f.scheduler.run(async () => 'next lease'));
  const maintenance = await settle(f.scheduler.withRuntimeStopped(async () => 'maintenance'));
  const later = await settle(f.scheduler.run(async () => 'a later lease'));
  const shutdown = await settle(f.scheduler.shutdown());
  return { first, next, maintenance, later, shutdown, spawned: f.spawned };
}
const usable = { next: { ok: true, value: 'next lease' }, maintenance: { ok: true, value: 'maintenance' }, later: { ok: true, value: 'a later lease' }, shutdown: { ok: true, value: undefined } };

test('a helper that cannot be spawned (ENOENT, no process) is a failed start and leaves the runtime and scheduler usable', async () => {
  const f = await fixture(root => join(root, 'missing', 'MoonAlizaHost.exe'));
  if (!windows) stubWin32();
  const o = await sequence(f);
  // The precondition: spawn was attempted once and no helper process ever existed.
  expect(o.spawned).toEqual([{ pid: undefined }]);
  expect(o.first.ok).toBe(false);
  expect(!o.first.ok && o.first.error[0]).toEqual({ message: 'RUNTIME_STARTUP_FAILED' });
  expect(!o.first.ok && o.first.error[1]).toMatchObject({ code: 'ENOENT' });
  expect(o).toMatchObject(usable);
});

test('a launch refused before spawning (a .cmd runtime) is a failed start and leaves the runtime and scheduler usable', async () => {
  const f = await fixture(root => join(root, 'missing', 'MoonAlizaHost.exe'), 'ollama.cmd');
  if (!windows) stubWin32();
  const o = await sequence(f);
  expect(o.spawned).toEqual([]);
  expect(o.first).toEqual({ ok: false, error: [{ message: 'RUNTIME_STARTUP_FAILED' }, { message: 'BATCH_REQUIRES_EXPLICIT_SHELL' }] });
  expect(o).toMatchObject(usable);
});

test.skipIf(windows)('off Windows, the launch refusal WINDOWS_REQUIRED is a failed start, not an unconfirmed Stop', async () => {
  const f = await fixture(root => join(root, 'missing', 'MoonAlizaHost.exe'));
  const o = await sequence(f);
  expect(o.spawned).toEqual([]);
  expect(o.first).toEqual({ ok: false, error: [{ message: 'RUNTIME_STARTUP_FAILED' }, { message: 'WINDOWS_REQUIRED' }] });
  expect(o).toMatchObject(usable);
});

describe.skipIf(windows)(`a helper process that existed (${FAKE_HELPER_SKIP})`, () => {
  test('control: it reports exited without a start, so Stop is confirmed and the next lease runs', async () => {
    const f = await fixture(async root => (await fakeHelper(join(root, 'MoonAlizaHost.exe'), `
process.stdin.once('data', () => { process.stderr.write('{"status":"exited","code":1,"cancelled":false,"timedOut":false}\\n'); process.exit(0); });`)).path);
    stubWin32();
    const o = await sequence(f);
    expect(o.spawned).toHaveLength(1); expect(typeof o.spawned[0]!.pid).toBe('number');
    expect(o.first).toEqual({ ok: false, error: [{ message: 'RUNTIME_EXITED' }] });
    expect(o).toMatchObject(usable);
  });

  test('it dies with no terminal record, so its Stop is unconfirmed and the runtime and scheduler stay faulted', async () => {
    const f = await fixture(async root => (await fakeHelper(join(root, 'MoonAlizaHost.exe'), `
process.stdin.once('data', () => process.exit(0));`)).path);
    stubWin32();
    const o = await sequence(f);
    expect(o.spawned).toHaveLength(1); expect(typeof o.spawned[0]!.pid).toBe('number');
    const unconfirmed = { ok: false, error: expect.arrayContaining([{ message: 'RUNTIME_STOP_UNCONFIRMED' }]) };
    expect(o.first).toEqual(unconfirmed);
    expect(o.next).toEqual(unconfirmed); expect(o.maintenance).toEqual(unconfirmed); expect(o.later).toEqual(unconfirmed); expect(o.shutdown).toEqual(unconfirmed);
    await expect(f.owner.stop()).rejects.toThrow('RUNTIME_STOP_UNCONFIRMED');
  });
});
