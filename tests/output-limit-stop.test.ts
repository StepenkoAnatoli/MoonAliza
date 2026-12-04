import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { spawnOwned } from '../src/tools/commands';
import { installHelperDouble, removeHelperDouble, tick, type HelperDouble } from './fixtures/helper-double';

// spawnOwned's result for an output-limit stop it makes itself (stopOnOutputLimit, the option every review kit child
// uses). The helper is the in-process double, scripted after native/host.cpp; tests/guarded-process.test.ts runs the real
// one on Windows. The review's freeze and packaging over this result are in tests/research-review-main.test.ts.
const roots: string[] = [];
afterEach(() => { removeHelperDouble(); roots.splice(0).forEach(root => rmSync(root, { recursive: true, force: true })); });
const scratch = () => { const root = mkdtempSync(join(tmpdir(), 'moonaliza-owned-')); roots.push(root); return root; };
const request = (cwd: string, maxOutputBytes = 60000) => ({ executable: join(cwd, 'node.exe'), args: ['check.js'], cwd, env: {}, timeoutMs: 60000, maxOutputBytes });

/**
 * host.cpp while the child runs: its output is relayed (:157-165) and the wait loop (:169-173) ends the job once the
 * control thread has seen its pipe end (:155-156), which sets `cancelled` whoever ended it; the record carries it (:179).
 * The child here would print 1 MiB and then exit 0.
 */
function overflowingChild(beforeRecord?: () => void) {
  return async (helper: HelperDouble) => {
    for (let written = 0; written < 1024 * 1024 && !helper.controlClosed; written += 4096) { helper.write('x'.repeat(4096)); await tick(); }
    beforeRecord?.();
    helper.record({ status: 'exited', code: helper.controlClosed ? 1 : 0, cancelled: helper.controlClosed, timedOut: false });
    helper.exit();
  };
}

test('an output-limit stop that spawnOwned makes itself is reported as truncated, not as cancelled', async () => {
  const { launches } = installHelperDouble(overflowingChild());
  const result = await spawnOwned(request(scratch(), 256 * 1024), undefined, { helperPath: 'C:\\app\\MoonAlizaHost.exe', stopOnOutputLimit: true });
  expect(launches[0]!.controlClosed).toBe(true); // spawnOwned ended the control pipe, and the helper said cancelled
  expect({ ...result, output: Buffer.byteLength(result.output) }).toEqual({ status: 'exited', code: 1, output: 256 * 1024, truncated: true, cancelled: false, timedOut: false });
});

test('the caller\'s Stop is still cancelled: alone, and when it comes after an output-limit stop', async () => {
  const stop = new AbortController();
  installHelperDouble(async helper => { helper.write('started\n'); stop.abort(); while (!helper.controlClosed) await tick(); await overflowingChild()(helper); });
  expect(await spawnOwned(request(scratch()), stop.signal, { helperPath: 'C:\\app\\MoonAlizaHost.exe', stopOnOutputLimit: true })).toMatchObject({ status: 'exited', truncated: false, cancelled: true });
  removeHelperDouble();
  const late = new AbortController();
  installHelperDouble(overflowingChild(() => late.abort()));
  expect(await spawnOwned(request(scratch(), 4096), late.signal, { helperPath: 'C:\\app\\MoonAlizaHost.exe', stopOnOutputLimit: true })).toMatchObject({ status: 'exited', truncated: true, cancelled: true });
});

test('control: without stopOnOutputLimit the child runs on, its output is cut and nothing is cancelled', async () => {
  const { launches } = installHelperDouble(overflowingChild());
  const result = await spawnOwned(request(scratch(), 256 * 1024), undefined, { helperPath: 'C:\\app\\MoonAlizaHost.exe' });
  expect(launches[0]!.controlClosed).toBe(false);
  expect({ ...result, output: Buffer.byteLength(result.output) }).toEqual({ status: 'exited', code: 0, output: 256 * 1024, truncated: true, cancelled: false, timedOut: false });
});
