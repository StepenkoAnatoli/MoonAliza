import { spawnOwned, safeCommandEnvironment } from '../../../src/tools/commands.ts';
import { fileURLToPath } from 'node:url';
const helperPath = fileURLToPath(new URL('../../../.build/native/MoonAlizaHost.exe', import.meta.url));
await spawnOwned({ executable: process.execPath, args: [fileURLToPath(new URL('./tree.mjs', import.meta.url)), process.argv[2]], cwd: process.cwd(), env: safeCommandEnvironment(), timeoutMs: 60000, maxOutputBytes: 8192 }, undefined, { helperPath });
