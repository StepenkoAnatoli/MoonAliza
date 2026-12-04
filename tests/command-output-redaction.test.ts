import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { CommandBroker, type CommandContext } from '../src/main/commands';
import { Vault } from '../src/main/vault';
import { canonicalHash } from '../src/engine/policy';
import { spawnOwned, type OwnedResult } from '../src/tools/commands';
import { installHelperDouble, removeHelperDouble } from './fixtures/helper-double';

// Command output reaches the model only through the broker's public result, which passes it through the vault's
// redaction. spawnOwned has already cut the output at the plan's 60000-byte limit by then, so a saved value that the cut
// splits must not survive as a prefix the exact-value match cannot see. Wired as src/main/index.ts wires the broker: the
// real CommandBroker, the real spawnOwned (its helper is the in-process double) and the real Vault holding the value.
const roots: string[] = [];
afterEach(async () => {
  removeHelperDouble();
  for (const root of roots.splice(0)) {
    const child = relative(resolve(tmpdir()), root); if (!child || child.startsWith('..') || isAbsolute(child)) throw new Error('FIXTURE_PATH');
    await rm(root, { recursive: true, force: true });
  }
});
const LIMIT = 60000;
const SECRET = 'test-credential-0123456789abcdef0123456789abcdef'; // ASCII and without an 'x', so the filler never matches it
const filler = (bytes: number) => 'x'.repeat(bytes);

async function vault(values: string[]) {
  const root = await mkdtemp(join(tmpdir(), 'moonaliza-redaction-')); roots.push(root);
  const key = randomBytes(32);
  const cryptor = {
    isEncryptionAvailable: () => true,
    encryptString(value: string) { const iv = randomBytes(12); const cipher = createCipheriv('aes-256-gcm', key, iv); const text = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]); return Buffer.concat([iv, cipher.getAuthTag(), text]); },
    decryptString(value: Buffer) { const decipher = createDecipheriv('aes-256-gcm', key, value.subarray(0, 12)); decipher.setAuthTag(value.subarray(12, 28)); return Buffer.concat([decipher.update(value.subarray(28)), decipher.final()]).toString('utf8'); },
  };
  const store = new Vault(join(root, 'vault'), cryptor); await store.initialize('epoch-1');
  for (const value of values) await store.commit(await store.saveStaged(value));
  return { root, store };
}

/** A broker whose `run(stdout)` executes one approved `node` command whose child prints `stdout` and exits 0. */
async function broker(values: string[]) {
  const { root, store } = await vault(values);
  const project = join(root, 'project'); await mkdir(project);
  const installed = join(root, 'installed'); await mkdir(installed); await writeFile(join(installed, 'node.exe'), 'installed executable fixture');
  const context: CommandContext = {
    run: { id: 'r', projectId: 'p', mode: 'build', status: 'running', trustRevision: 1, policyRevision: 1 },
    project: { id: 'p', rootPath: project, trusted: true, trustRevision: 1, policy: { revision: 1, inference: 'local-only', research: 'off' } },
  };
  const raw: OwnedResult[] = [];
  const commands = new CommandBroker({ context: async () => context, environment: { PATH: installed }, protectedRoots: [],
    execute: async (request, signal) => { const result = await spawnOwned(request, signal, { helperPath: join(root, 'MoonAlizaHost.exe') }); raw.push(result); return result; },
    redact: (text, options) => store.redact(text, options) });
  const signal = new AbortController().signal;
  const plan = await commands.prepare('r', { program: 'node', args: [] }, signal);
  expect(plan.maxOutputBytes).toBe(LIMIT);
  const inputHash = canonicalHash(plan); let count = 0;
  return {
    raw,
    /** One approved execution (a broker runs an operation once, so each gets its own id). */
    async run(stdout: string): Promise<OwnedResult> {
      const id = `op-${++count}`;
      context.operation = { id, runId: 'r', projectId: 'p', kind: 'command', status: 'started', inputHash, trustRevision: 1, policyRevision: 1, input: plan };
      context.approval = { operationId: id, projectId: 'p', inputHash, trustRevision: 1, policyRevision: 1, decision: 'allow' };
      installHelperDouble(helper => { helper.write(stdout); helper.record({ status: 'exited', code: 0, cancelled: false, timedOut: false }); helper.exit(); });
      try { return await commands.execute('r', id, signal); } finally { removeHelperDouble(); }
    },
  };
}
/** The longest non-empty prefix of `value` that `text` ends with, or ''. */
function trailingPrefix(text: string, value: string) {
  for (let n = value.length; n >= 1; n--) if (text.endsWith(value.slice(0, n))) return value.slice(0, n);
  return '';
}

test('a saved value that the 60000-byte cut splits leaves none of its bytes in the tool result, at every cut position', async () => {
  const b = await broker([SECRET]);
  for (let k = 1; k < SECRET.length; k++) {
    // The command prints the value with its first k bytes before the cut, then more output.
    const result = await b.run(filler(LIMIT - k) + SECRET + '\nmore output\n');
    const raw = b.raw.at(-1)!;
    expect(raw.truncated, `k=${k}`).toBe(true); expect(Buffer.byteLength(raw.output)).toBe(LIMIT); // spawnOwned cut it, before redaction
    expect(trailingPrefix(result.output, SECRET), `k=${k}`).toBe('');
    expect(result.output, `k=${k}`).toBe(filler(LIMIT - k)); // cut back to where the value began, and nothing else lost
    expect(result).toMatchObject({ status: 'exited', code: 0, truncated: true });
  }
}, 60000);

test('control: the output limit and redaction otherwise work as before', async () => {
  const b = await broker([SECRET]);
  // The whole value before the cut is redacted, and the output keeps going up to the limit.
  const whole = await b.run(filler(100) + SECRET + filler(LIMIT));
  expect(b.raw.at(-1)!.truncated).toBe(true);
  expect(whole.output).toBe(filler(100) + '[redacted]' + filler(LIMIT - 100 - SECRET.length));
  expect(whole.truncated).toBe(true);
  // A cut with no saved value at the end keeps every byte.
  const plain = await b.run(filler(LIMIT + 10));
  expect(plain).toMatchObject({ output: filler(LIMIT), truncated: true });
  // An output that ended by itself is complete: it is not cut back, whatever it ends with.
  const complete = await b.run(filler(10) + SECRET.slice(0, 12));
  expect(complete).toMatchObject({ output: filler(10) + SECRET.slice(0, 12), truncated: false });
});

test('a value with multi-byte characters cut at any byte, including inside a character, leaves none of its bytes', async () => {
  const value = 'tok-ключ-🔑-0123456789'; const { store } = await vault([value, SECRET]);
  const bytes = Buffer.concat([Buffer.from(filler(100)), Buffer.from(value)]);
  for (let cut = 101; cut < bytes.length; cut++) {
    // What spawnOwned keeps: the first `cut` bytes, decoded (a split character becomes U+FFFD).
    const text = bytes.subarray(0, cut).toString('utf8');
    expect(await store.redact(text, { truncated: true }), `cut=${cut}`).toBe(filler(100));
  }
});

test('the cut goes back past every saved value it would split: a value inside a longer one, and one a split value overlaps', async () => {
  const short = 'alpha-credential-1234'; const long = `${short}-long-tail`; const overlapping = '1234-beta-credential';
  const { store } = await vault([short, long, overlapping, SECRET]);
  // The longer value is cut after the shorter one it starts with: neither may leave a byte.
  expect(await store.redact(`${filler(50)}${short}-lo`, { truncated: true })).toBe(filler(50));
  // A value cut inside, which overlaps a whole value before it: cutting back to its start would leave that one's prefix.
  expect(await store.redact(`${filler(50)}alpha-credential-1234-be`, { truncated: true })).toBe(filler(50));
  // Control: whole values before a clean cut are only redacted.
  expect(await store.redact(`${filler(5)}${short} ${overlapping} ${filler(5)}`, { truncated: true })).toBe(`${filler(5)}[redacted] [redacted] ${filler(5)}`);
});
