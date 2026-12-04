import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { Store } from '../src/engine/store';
import { Application } from '../src/engine/application';
import { spawnOwned, type OwnedIdentity, type OwnedResult } from '../src/tools/commands';
import type { CommandPlan } from '../src/shared/commands';
import { installHelperDouble, removeHelperDouble, type HelperDouble } from './fixtures/helper-double';

// spawnOwned's status for a helper failure record (native/host.cpp:52), and what Build makes of it. `failed` promises
// that no command ran; a command that may have run is `unknown` (journal before effect). The helper is the in-process
// double, scripted after host.cpp; the Windows-only tests run the real one.
const roots: string[] = []; const stores: Store[] = [];
afterEach(() => { removeHelperDouble(); stores.splice(0).forEach(store => store.close()); roots.splice(0).forEach(root => rmSync(root, { recursive: true, force: true })); });
const scratch = () => { const root = mkdtempSync(join(tmpdir(), 'moonaliza-owned-')); roots.push(root); return root; };
const request = (cwd: string) => ({ executable: join(cwd, 'node.exe'), args: ['check.js'], cwd, env: {}, timeoutMs: 60000, maxOutputBytes: 60000 });

/**
 * host.cpp after CreateProcessW: (with --report-start) the started record (:146-154), ResumeThread (:167), the child
 * runs and has its effect, then a helper failure: JOB_QUERY_FAILED (:177) is printed after the run.
 */
function runsThenFails(effects: string[], error: string | undefined) {
  return (helper: HelperDouble) => {
    if (helper.args.includes('--report-start')) helper.record({ event: 'started', pid: 4242, createdAt: '1' });
    effects.push('ran'); helper.write('child output: ran to completion\n');
    helper.record(error === undefined ? { status: 'failed' } : { status: 'failed', error });
    helper.exit();
  };
}

test('a helper failure after the child ran is unknown, not failed: after a reported start, and as the broker launches (no start report)', async () => {
  const effects: string[] = []; const starts: OwnedIdentity[] = [];
  installHelperDouble(runsThenFails(effects, 'JOB_QUERY_FAILED'));
  const reported = await spawnOwned(request(scratch()), undefined, { helperPath: 'C:\\app\\MoonAlizaHost.exe', onStarted: identity => starts.push(identity) });
  expect(starts).toEqual([{ pid: 4242, createdAt: '1' }]); expect(effects).toEqual(['ran']);
  expect(reported).toMatchObject({ status: 'unknown', code: null, output: 'child output: ran to completion\n' });
  // src/main/index.ts launches commands without onStarted: no start record, and the same failure after the run.
  expect(await spawnOwned(request(scratch()), undefined, { helperPath: 'C:\\app\\MoonAlizaHost.exe' })).toMatchObject({ status: 'unknown' });
  // After a reported start any failure is unknown, even one the helper otherwise prints only before the child runs.
  removeHelperDouble(); installHelperDouble(runsThenFails(effects, 'SPAWN_FAILED'));
  expect(await spawnOwned(request(scratch()), undefined, { helperPath: 'C:\\app\\MoonAlizaHost.exe', onStarted: () => {} })).toMatchObject({ status: 'unknown' });
  // A failure record the helper does not print before a launch (an unknown code, or none) cannot promise the child never ran.
  for (const error of ['A_FUTURE_CODE', undefined]) {
    removeHelperDouble(); installHelperDouble(runsThenFails(effects, error));
    expect(await spawnOwned(request(scratch()), undefined, { helperPath: 'C:\\app\\MoonAlizaHost.exe' }), String(error)).toMatchObject({ status: 'unknown' });
  }
});

test('control: every failure the helper reports before the child can run stays failed', async () => {
  // host.cpp:101-150: before CreateProcessW, or (JOB_ASSIGN_FAILED, PROCESS_IDENTITY_FAILED) with the suspended child terminated.
  for (const error of ['INVALID_MODE', 'INVALID_PROTOCOL', 'INVALID_REQUEST', 'INVALID_GUARDS', 'GUARD_FAILED', 'ADMISSION_CANCELLED', 'JOB_CREATE_FAILED', 'JOB_CONFIG_FAILED', 'PIPE_FAILED', 'STDIN_FAILED', 'HANDLE_LIST_FAILED', 'SPAWN_FAILED', 'JOB_ASSIGN_FAILED', 'PROCESS_IDENTITY_FAILED']) {
    installHelperDouble(helper => { helper.record({ status: 'failed', error }); helper.exit(); });
    expect(await spawnOwned(request(scratch()), undefined, { helperPath: 'C:\\app\\MoonAlizaHost.exe' }), error).toMatchObject({ status: 'failed', code: null });
    removeHelperDouble();
  }
});

/** A Build run whose model proposes one command; main's broker runs the approved plan through spawnOwned (src/main/index.ts). */
async function buildRun(helper: (helper: HelperDouble) => void) {
  const root = scratch();
  const store = new Store(join(root, 'state.sqlite')); stores.push(store);
  const at = new Date().toISOString();
  store.putProject({ id: 'p1', rootPath: root, pathLabel: root, name: 'Example', trusted: true, trustRevision: 1, policy: { revision: 1, inference: 'local-only', research: 'off' }, missing: false, createdAt: at });
  store.putProfile({ id: 'profile1', name: 'Local', kind: 'ollama', endpoint: 'http://127.0.0.1:11434', model: 'test', contextTokens: 8192, outputTokens: 512, locality: 'local', revision: 1, revisionId: 'v1', createdAt: at, updatedAt: at });
  const plan: CommandPlan = { executable: join(root, 'node.exe'), args: ['check.js'], cwd: root, env: {}, timeoutMs: 1000, maxOutputBytes: 60000, files: [{ path: join(root, 'node.exe'), sha256: '0'.repeat(64) }], environmentPolicy: 'ordinary-windows-v1' };
  let steps = 0; let ready!: () => void; const awaiting = new Promise<void>(resolve => { ready = resolve; });
  const app = new Application(store, {
    publish(event) { if (event.type === 'approval.required') ready(); },
    async prepareCommand() { return plan; },
    async executeCommand(_runId, operationId, signal): Promise<OwnedResult> {
      installHelperDouble(helper);
      try { return await spawnOwned(store.getOperation(operationId)!.input as CommandPlan, signal, { helperPath: 'C:\\app\\MoonAlizaHost.exe' }); } finally { removeHelperDouble(); }
    },
    async infer() {
      steps++;
      if (steps === 1) return { content: '', outcome: 'tool_calls', toolCalls: [{ id: 'cmd', name: 'run_command', input: { program: 'node', args: ['check.js'] } }] };
      return { content: 'Done.', outcome: 'complete' };
    },
  }, { dataDirectory: join(root, 'data') });
  const handle = (method: string, params: unknown, id: string) => app.handle({ protocolVersion: 1, clientRequestId: id, method, params });
  const { session } = await handle('session.create', { projectId: 'p1' }, 'create') as { session: { id: string } };
  const { run } = await handle('run.start', { sessionId: session.id, mode: 'build', profileId: 'profile1', prompt: 'Run the check' }, 'start') as { run: { id: string } };
  await awaiting;
  const { operations } = await handle('approval.list', { runId: run.id }, 'pending') as { operations: import('../src/shared').Operation[] }; const op = operations[0]!;
  await handle('approval.decide', { operationId: op.id, projectId: op.projectId, inputHash: op.inputHash, policyRevision: op.policyRevision, trustRevision: op.trustRevision, decision: 'allow' }, 'approve');
  await app.whenIdle();
  const failure = (await handle('session.read', { sessionId: session.id }, 'read') as { failure: { code: string } | null }).failure;
  const outcome = { steps, operation: store.getOperation(op.id)!.status, run: store.getRun(run.id)!.status, failure: failure?.code ?? null, recovery: (await handle('recovery.list', { projectId: 'p1' }, 'recovery') as { pendingCount: number }).pendingCount };
  // Another Build task in the project: refused while the outcome waits for review.
  const next = await handle('run.start', { sessionId: session.id, mode: 'build', profileId: 'profile1', prompt: 'Again' }, 'next').then(() => 'started', (error: Error) => error.message);
  await app.whenIdle();
  return { ...outcome, next };
}

test('in Build, a command whose helper failed after the run is an unknown outcome: the run stops and Build waits for review', async () => {
  const effects: string[] = [];
  expect(await buildRun(runsThenFails(effects, 'JOB_QUERY_FAILED'))).toEqual({ steps: 1, operation: 'unknown', run: 'failed', failure: 'COMMAND_UNKNOWN', recovery: 1, next: 'RECOVERY_REQUIRED' });
  expect(effects).toEqual(['ran']);
});

test('control: in Build, a helper that dies with no record is unknown too, and a launch that never ran is a plain failure', async () => {
  expect(await buildRun(helper => { helper.write('child output\n'); helper.exit(); })).toEqual({ steps: 1, operation: 'unknown', run: 'failed', failure: 'COMMAND_UNKNOWN', recovery: 1, next: 'RECOVERY_REQUIRED' });
  expect(await buildRun(helper => { helper.record({ status: 'failed', error: 'SPAWN_FAILED' }); helper.exit(); })).toEqual({ steps: 2, operation: 'failed', run: 'completed', failure: null, recovery: 0, next: 'started' });
});
