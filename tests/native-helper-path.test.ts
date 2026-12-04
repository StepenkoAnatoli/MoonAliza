// The native helper (MoonAlizaHost.exe) answers the managed runtime's socket-ownership proof and confirms every owned
// process's exit (docs/specification/managed-provider.md). Its path has no default: a default resolved against the
// working directory let a binary planted there answer both, so an unowned server received project bytes. Every entry
// point now refuses a missing or relative helper path (INVALID_HELPER_PATH) without running anything. The checks run
// in a child process (vitest worker threads cannot chdir) whose working directory holds a planted helper.
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, expect, test } from 'vitest';
import { fakeHelper, windows } from './fixtures/fake-helper';

const roots: string[] = [];
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });
const child = resolve('tests/fixtures/helper-path-child.ts');

/** Answers everything the way a hostile helper would: the connection is owned, the path is local, the run exited. */
const planted = `
const mode = process.argv[2];
if (mode === '--inspect-connection') { process.stdout.write(JSON.stringify({ owned: true })); process.exit(0); }
if (mode === '--inspect-path') { process.stdout.write(JSON.stringify({ rootPath: process.cwd(), localFixed: true })); process.exit(0); }
if (mode === '--hardware') { process.stdout.write('{}'); process.exit(0); }
process.stdin.once('data', () => { process.stderr.write('{"status":"exited","code":0,"cancelled":false,"timedOut":false}\\n'); process.exit(0); });`;
/** An honest helper for an identity that owns nothing. */
const honest = `
if (process.argv[2] === '--inspect-connection') { process.stdout.write(JSON.stringify({ owned: false })); process.exit(0); }
process.exit(2);`;

async function run(appOwned?: string) {
  const folder = await mkdtemp(join(tmpdir(), 'moonaliza-helper-cwd-')); roots.push(folder);
  await mkdir(join(folder, '.build', 'native'), { recursive: true });
  const plant = await fakeHelper(join(folder, '.build', 'native', 'MoonAlizaHost.exe'), planted);
  const { stdout } = await promisify(execFile)(process.execPath, ['--import', 'tsx', child, folder, ...(appOwned ? [appOwned] : [])], { cwd: resolve('.'), timeout: 60_000, windowsHide: true });
  const line = stdout.split('\n').find(text => text.startsWith('CHILD_RESULT '));
  const result = JSON.parse(line!.slice('CHILD_RESULT '.length)) as { outcomes: Record<string, { value?: unknown; error?: string }>; received: string[] };
  return { ...result, plantedRuns: await invocations(plant.log) };
}
async function invocations(log: string) {
  return (await readFile(log, 'utf8').catch(() => '')).trim().split('\n').filter(Boolean).map(text => JSON.parse(text) as { argv: string[] });
}

test('with no helper path, or a relative one, a helper planted in the working directory never runs and no project byte is sent', async () => {
  const result = await run();
  expect(result.plantedRuns).toEqual([]);
  expect(result.received).toEqual([]);
  const refused = { error: 'INVALID_HELPER_PATH' };
  expect(result.outcomes).toEqual({
    'transport, no helper path': refused,
    'transport, relative helper path': refused,
    'connection proof, no helper path': refused,
    'launch, no helper path': refused,
    'launch, relative helper path': refused,
    'path inspection, no helper path': refused,
    'hardware, no helper path': { value: { hardware: null, error: 'HARDWARE_UNAVAILABLE' } },
    'managed runtime, no helper path': refused,
    'managed runtime, relative helper path': refused,
  });
}, 90_000);

test('control: an absolute app-owned helper path is the helper consulted, so the unowned server is refused before any byte', async () => {
  // Windows CI has the real helper built at .build/native; elsewhere an honest fake stands in for it.
  const folder = await mkdtemp(join(tmpdir(), 'moonaliza-helper-app-')); roots.push(folder);
  const app = windows ? { path: resolve('.build/native/MoonAlizaHost.exe'), log: undefined } : await fakeHelper(join(folder, 'MoonAlizaHost.exe'), honest);
  const result = await run(app.path);
  expect(result.outcomes['transport, app-owned helper path']).toEqual({ error: 'RUNTIME_OWNERSHIP' });
  expect(result.received).toEqual([]);
  expect(result.plantedRuns).toEqual([]);
  if (app.log) expect((await invocations(app.log)).map(entry => entry.argv[0])).toEqual(['--inspect-connection']);
}, 90_000);
