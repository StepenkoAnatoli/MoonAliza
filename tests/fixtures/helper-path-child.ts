// Run by tests/native-helper-path.test.ts as `node --import tsx <this file> <folder> [app-owned helper]`, in its own
// process because vitest worker threads cannot chdir. It makes <folder> (which holds a planted
// .build/native/MoonAlizaHost.exe) the working directory, then calls every entry point that runs the native helper
// with no helper path and with a relative one (or, given an app-owned helper, only the transport with that path), and
// prints one line: CHILD_RESULT <json>.
// The @ts-expect-error lines are part of the test: they fail typecheck if a helper path ever becomes optional again.
import { createServer } from 'node:http';
import { probeHardware } from '../../src/models/hardware';
import { ManagedOllamaRuntime } from '../../src/models/managed-ollama';
import { ownedLoopbackFetcher } from '../../src/models/owned-transport';
import { inspectOwnedConnection, inspectProjectPath, spawnOwned } from '../../src/tools/commands';

const [folder, appOwned] = process.argv.slice(2) as [string, string | undefined];
process.chdir(folder);
const received: string[] = [];
const server = createServer((request, response) => {
  let body = ''; request.on('data', chunk => { body += chunk; });
  request.on('end', () => { received.push(`${request.method} ${request.url} ${body}`); response.setHeader('Content-Type', 'application/json'); response.end('{"unrelated":true}'); });
});
await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
const port = (server.address() as { port: number }).port;

// What the removed default resolved: the planted file, through the working directory.
const relativePath = '.build/native/MoonAlizaHost.exe';
// No process is this identity; an honest helper answers owned:false for it.
const identity = { pid: 1, createdAt: '1' };
const chat = (helperPath: string) => ownedLoopbackFetcher(identity, port, { assertCurrent() {}, helperPath })(`http://127.0.0.1:${port}/api/chat`, { method: 'POST', body: 'private-project-prompt-marker' });
const command = { executable: process.platform === 'win32' ? 'C:\\runtime\\ollama.exe' : '/runtime/ollama.exe', args: ['serve'], cwd: folder, env: {}, timeoutMs: 1000, maxOutputBytes: 100 };
const outcomes: Record<string, { value?: unknown; error?: string }> = {};
async function attempt(name: string, run: () => Promise<unknown>) {
  try { outcomes[name] = { value: await run() }; } catch (error) { outcomes[name] = { error: (error as Error).message }; }
}

/** Every entry point that runs the helper, called with no helper path and with a relative one. */
async function withoutHelperPath() {
  // @ts-expect-error the helper path is required
  await attempt('transport, no helper path', () => ownedLoopbackFetcher(identity, port, { assertCurrent() {} })(`http://127.0.0.1:${port}/api/chat`, { method: 'POST', body: 'private-project-prompt-marker' }));
  await attempt('transport, relative helper path', () => chat(relativePath));
  // @ts-expect-error the helper path is required
  await attempt('connection proof, no helper path', () => inspectOwnedConnection(identity, port, 1, {}));
  // @ts-expect-error the helper path is required
  await attempt('launch, no helper path', () => spawnOwned(command, undefined, {}));
  await attempt('launch, relative helper path', () => spawnOwned(command, undefined, { helperPath: relativePath }));
  // @ts-expect-error the helper path is required
  await attempt('path inspection, no helper path', () => inspectProjectPath(folder, {}));
  // @ts-expect-error the helper path is required
  await attempt('hardware, no helper path', () => probeHardware({ runtimeIdentity: 'child' }));
  // @ts-expect-error the helper path is required
  await attempt('managed runtime, no helper path', async () => { new ManagedOllamaRuntime(); return 'constructed'; });
  await attempt('managed runtime, relative helper path', async () => { new ManagedOllamaRuntime(relativePath); return 'constructed'; });
}

// spawnOwned refuses outside Windows before it looks at the helper; this process only, as the vitest stubs do.
const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
Object.defineProperty(process, 'platform', { ...platform, value: 'win32' });
try {
  // With an app-owned helper (the control), only that path is exercised.
  if (appOwned) await attempt('transport, app-owned helper path', () => chat(appOwned));
  else await withoutHelperPath();
} finally { Object.defineProperty(process, 'platform', platform); }
server.close();
console.log(`CHILD_RESULT ${JSON.stringify({ outcomes, received })}`);
