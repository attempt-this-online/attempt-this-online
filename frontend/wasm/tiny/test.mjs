// Usage: node frontend/wasm/tiny/test.mjs <staged asset leaf> <pinned upstream archive>
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash, webcrypto } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import vm from 'node:vm';

const [leaf, archive] = process.argv.slice(2);
assert.ok(leaf && archive, 'Pass the staged asset leaf and pinned upstream archive');
assert.equal(createHash('sha256').update(readFileSync(archive)).digest('hex'),
  '92cbbd2f641e4d00f6a90da9f2c28f97b3007bb524379f0041d1c182a0a20bec');
const binary = readFileSync(join(leaf, 'tiny-brainfuck.wasm'));
const script = new vm.Script(readFileSync(new URL('../../public/wasm/tiny-brainfuck.js', import.meta.url), 'utf8'));
const catalog = JSON.parse(readFileSync(new URL('../../../languages.json', import.meta.url), 'utf8'));
const names = { extended_brainfuck_type_I: 'extended-brainfuck-type-i', random_brainfuck: 'random-brainfuck' };
const languages = ['alphuck', 'brainbool', 'brainlove', 'tinybf', ...Object.keys(names), 'ooocode'];
const runDir = mkdtempSync(join(tmpdir(), 'ato-tiny-test-'));

async function runWorker(language, source, stdin = '', options = [], programArguments = [], crypto = webcrypto) {
  const stdout = [], stderr = [];
  const messages = { stdout, stderr };
  let done;
  const self = {
    location: { href: 'https://localhost/wasm/tiny-brainfuck.js' },
    crypto,
    postMessage(result) {
      if (result.type in messages) messages[result.type].push(Buffer.from(result.bytes));
      else done = result;
    },
  };
  script.runInNewContext({ self, Uint8Array, URL, WebAssembly, fetch: async url => {
    assert.equal(url.href, 'https://localhost/wasm/assets/tiny/tiny-brainfuck.wasm');
    return { ok: true, arrayBuffer: async () => binary };
  }});
  await self.onmessage({ data: {
    language, code: Buffer.from(source), input: Buffer.from(stdin), options, programArguments, timeout: 10,
  }});
  return { ...done, stdout: Buffer.concat(stdout), stderr: Buffer.concat(stderr) };
}

async function compare(label, language, code, input = '', options = [], programArguments = [], expected) {
  const actual = await runWorker(language, code, input, options, programArguments);
  writeFileSync(join(runDir, 'code'), code);
  const native = spawnSync('timeout', ['--kill-after=1s', '20s',
    join(runDir, 'source', names[language] || language), ...options, 'code', ...programArguments], {
    cwd: runDir, input: Buffer.from(input), timeout: 25000,
    env: { ...process.env, LC_ALL: 'C.UTF-8', POSIXLY_CORRECT: undefined, GETOPT_COMPATIBLE: undefined },
  });
  assert.ifError(native.error);
  assert.equal(actual.type, 'done', `${label}: ${actual.message}`);
  assert.equal(actual.code, native.status, label);
  assert.deepEqual(actual.stdout, native.stdout, label);
  if (actual.code) {
    assert.ok(actual.stderr.length && native.stderr.length, `${label}: diagnostic missing`);
  } else assert.deepEqual(actual.stderr, native.stderr, label);
  if (expected !== undefined) assert.deepEqual(actual.stdout, Buffer.from(expected), label);
  console.log(`ok ${label}`);
}

try {
  const { status, stderr } = spawnSync('tar', ['-xzf', archive, '--strip-components=1', '-C', runDir]);
  assert.equal(status, 0, String(stderr));
  // Keep the upstream scripts outside the file names written by the ATO wrappers.
  mkdirSync(join(runDir, 'source'));
  for (const language of [...languages, 'brainfuck']) {
    const name = names[language] || language;
    renameSync(join(runDir, name), join(runDir, 'source', name));
  }
  for (const language of languages) {
    const fixture = catalog[language].hello_world;
    await compare(`${language} catalog fixture`, language, fixture.code, fixture.input, fixture.options, fixture.arguments, fixture.output);
  }
  await compare('Alphuck literal punctuation, escapes, high-byte stdin and EOF', 'alphuck', '+[.]\\o\n\x00jjoj\u00e9', [255], [], [], [255, 255, 0]);
  await compare('Brainbool default bit input and pointer wrap', 'brainbool', '<,.,.,.,.>+.', [49, 255, 0], [], [], '10001');
  const echoBits = ',.'.repeat(24) + '+';
  await compare('Brainbool packed argv flags after code and EOF', 'brainbool', echoBits, [129, 128], [], ['-bB'], [129, 128, 255]);
  await compare('Brainbool --, final source selector, incomplete byte', 'brainbool', ',.'.repeat(17), [0, 127], ['-b', '-B', '--'], ['./code'], [0, 127]);
  await compare('Brainlove inverted loop, mixed closures, break and storage', 'brainlove', '(+~].$>![~).', '', [], [], [1, 1]);
  await compare('Brainlove compile failure before stdout on invalid break', 'brainlove', '.~');
  await compare('TinyBF tokens across comments and dead-block shortcut', 'tinybf', '|a=b| | = + |k=l| = | ==', [2], [], [], [0]);
  await compare('TinyBF unmatched dead block', 'tinybf', '|= > |=|');
  await compare('Extended Type I bit ops and early return', 'extended_brainfuck_type_I', '+++${{.^.&.|.~.}.!@.', '', [], [], [12, 15, 3, 3, 252, 126]);
  await compare('Random Brainfuck byte mode, whitespace and Bash escapes', 'random_brainfuck', '\\+\\\n.<,.', [128], [], [], [1, 128]);
  await compare('oOo CODE uppercase ordering, ignored nonletters and tail', 'ooocode', 'Zz-éZ AAa Z.A.Y A_A-b XéZ', [224], [], [], [1, 224]);

  const random = await runWorker('random_brainfuck', '?.'.repeat(8193), '', [], [], {
    getRandomValues(bytes) { bytes.fill(73); },
  });
  assert.deepEqual(random.stdout, Buffer.alloc(8193, 73));
  const exactCap = await runWorker('brainlove', '.'.repeat(128 * 1024));
  assert.deepEqual(Array.from(exactCap.truncated), [false, false]);
  assert.equal(exactCap.stdout.length, 128 * 1024);
  const overCap = await runWorker('brainlove', '.'.repeat(128 * 1024 + 1));
  assert.deepEqual(Array.from(overCap.truncated), [true, false]);
  assert.equal(overCap.stdout.length, 128 * 1024);
  const oversized = await runWorker('brainlove', ' '.repeat(4 * 1024 * 1024 + 1));
  assert.equal(oversized.type, 'error');
  assert.match(oversized.message, /source exceeds/i);
  const unknownOption = await runWorker('brainbool', '.', '', ['--unsafe']);
  assert.equal(unknownOption.type, 'error');
  console.log('ok crypto refill, exact/overflow output cap, oversized source and unsupported option');
} finally {
  rmSync(runDir, { recursive: true, force: true });
}
