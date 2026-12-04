// Stand-ins for MoonAlizaHost.exe, so the TypeScript side of the helper protocol can be exercised off Windows.
// spawnOwned refuses outside win32, so tests stub process.platform the way research-journeys-network.test.ts does.
// A fake helper is a Node script with a shebang: only a POSIX exec can launch it, so tests that run one skip on Windows,
// where the real helper is built and used instead.
import { chmod, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
export const windows = process.platform === 'win32';
export const FAKE_HELPER_SKIP = 'POSIX only: a fake helper is a Node script that Windows cannot launch as an .exe';
export function stubWin32() { Object.defineProperty(process, 'platform', { ...platform, value: 'win32' }); }
export function restorePlatform() { Object.defineProperty(process, 'platform', platform); }

/**
 * Writes an executable Node script at `path` that stands in for the helper. `body` runs after a header that records
 * every invocation (argv and pid) as one JSON line in `${path}.log.jsonl`, so a test can tell whether it ever ran.
 * A package.json beside it makes Node run it as CommonJS even when the temp folder lies inside this "type": "module"
 * repository (Node refuses an unknown extension such as .exe in a module scope).
 */
export async function fakeHelper(path: string, body: string): Promise<{ path: string; log: string }> {
  const log = `${path}.log.jsonl`;
  await writeFile(join(dirname(path), 'package.json'), '{ "type": "commonjs" }\n');
  await writeFile(path, `#!${process.execPath}
const { appendFileSync } = require('node:fs');
appendFileSync(${JSON.stringify(log)}, JSON.stringify({ argv: process.argv.slice(2), pid: process.pid }) + '\\n');
${body}
`);
  await chmod(path, 0o755);
  return { path, log };
}
