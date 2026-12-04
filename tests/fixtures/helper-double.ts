import { EventEmitter } from 'node:events';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import { PassThrough } from 'node:stream';
import { finished } from 'node:stream/promises';

// An in-process stand-in for MoonAlizaHost.exe in spawnOwned's launch mode (native/host.cpp, wmain from :97). It replaces
// child_process.spawn and stubs process.platform to win32, as tests/research-journeys-network.test.ts does, so the real
// spawnOwned runs on any OS. Each test scripts what the helper does after it has read the request: relay the child's
// output, print its metadata lines, and exit. What only the native helper can show (Job Objects, CreateProcessW, the
// real control thread) is left to the Windows-only tests (tests/guarded-process.test.ts, tests/commands.test.ts).
const require = createRequire(import.meta.url);
const childProcess = require('node:child_process') as { spawn: (...args: unknown[]) => unknown };
const originalSpawn = childProcess.spawn;
const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;

export interface HelperDouble {
  /** The helper's arguments: `--guarded` and `--report-start` as spawnOwned passes them. */
  readonly args: readonly string[];
  /** The child's stdout, which the helper relays (host.cpp:157-165). */
  write(bytes: string | Buffer): void;
  /** One metadata line on stderr: an event (host.cpp:115, :153) or the terminal record (:52, :179). */
  record(value: object): void;
  /** True once the owner ended the control pipe: host.cpp's control thread sets `cancelled` on any return of its read (:155-156). */
  readonly controlClosed: boolean;
  /** The helper exits: its pipes close, then the process reports 'close'. */
  exit(): void;
}

/** Installs the double until `removeHelperDouble()`; `script` runs once per launch, after the request has arrived. */
export function installHelperDouble(script: (helper: HelperDouble) => void | Promise<void>): { launches: HelperDouble[] } {
  const launches: HelperDouble[] = [];
  childProcess.spawn = (_file: unknown, args: unknown) => {
    const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough() });
    let controlClosed = false; let exited = false;
    const helper: HelperDouble = {
      args: [...(args as string[])],
      write: bytes => { if (!exited) child.stdout.write(bytes); },
      record: value => { if (!exited) child.stderr.write(`${JSON.stringify(value)}\n`); },
      get controlClosed() { return controlClosed; },
      exit: () => {
        if (exited) return; exited = true; child.stdout.end(); child.stderr.end();
        void Promise.all([finished(child.stdout), finished(child.stderr)]).then(() => child.emit('close', 0, null));
      },
    };
    launches.push(helper);
    // The helper reads the whole request before it does anything (host.cpp:104-106); spawnOwned writes it in one call.
    child.stdin.once('data', () => {
      child.stdin.on('data', () => {}).once('end', () => { controlClosed = true; });
      void Promise.resolve().then(() => script(helper));
    });
    return child;
  };
  syncBuiltinESMExports();
  Object.defineProperty(process, 'platform', { ...platform, value: 'win32' });
  return { launches };
}

export function removeHelperDouble(): void {
  childProcess.spawn = originalSpawn; syncBuiltinESMExports();
  Object.defineProperty(process, 'platform', platform);
}

/** Yields to the event loop, as the helper's output thread and 10 ms wait loop do between reads (host.cpp:158-173). */
export const tick = () => new Promise<void>(done => setImmediate(done));
