import assert from 'node:assert/strict';
import { readFile, mkdtemp, writeFile, rm } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { Worker } from 'node:worker_threads';

const frontend = fileURLToPath(new URL('../../', import.meta.url));
const workerPath = join(frontend, 'public/wasm/native-brainfuck.js');
const catalog = JSON.parse(await readFile(join(frontend, '../languages.json'), 'utf8'));
const wasm = await WebAssembly.compile(await readFile(join(frontend, 'public/wasm/assets/native-brainfuck.wasm')));
assert.deepEqual(WebAssembly.Module.imports(wasm).map(({module, name, kind}) => [module, name, kind]),
  [['ato', 'write', 'function'], ['ato', 'read_byte', 'function']]);

const bootstrap = String.raw`
const { parentPort, workerData } = require('node:worker_threads');
const { readFile } = require('node:fs/promises');
const { fileURLToPath, pathToFileURL } = require('node:url');
global.self = global;
self.location = { href: pathToFileURL(workerData).href };
self.postMessage = (data, transfer) => parentPort.postMessage(data, transfer);
global.fetch = async url => new Response(await readFile(fileURLToPath(url)));
readFile(workerData, 'utf8').then(script => {
  require('node:vm').runInThisContext(script, { filename: workerData });
  parentPort.on('message', data => self.onmessage?.({ data }));
});
`;

async function run(code, input = new Uint8Array(), extra = {}, timeout = 5000) {
  const worker = new Worker(bootstrap, { eval: true, workerData: workerPath });
  const messages = [];
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      worker.terminate();
      resolve({ timeout: true, messages });
    }, timeout);
    function finish(value) { clearTimeout(timer); worker.terminate(); resolve(value); }
    worker.on('error', error => { clearTimeout(timer); worker.terminate(); reject(error); });
    worker.on('message', message => {
      messages.push(message);
      if (message.type === 'done' || message.type === 'error') {
        const bytes = type => Buffer.concat(messages.filter(m => m.type === type).map(m => Buffer.from(m.bytes)));
        finish({ ...message, stdout: bytes('stdout'), stderr: bytes('stderr'), messages });
      }
    });
    worker.postMessage({ language: 'brainfuck', code: Buffer.from(code), input: Buffer.from(input),
      options: [], programArguments: [], timeout: timeout / 1000, ...extra });
  });
}

const cases = [
  ['catalog hello', catalog.brainfuck.hello_world.code, '', Buffer.from(catalog.brainfuck.hello_world.output)],
  ['empty program', '', '', Buffer.alloc(0)],
  ['comments', 'ignored letters +.+.', '', Buffer.from([1, 2])],
  ['binary stdin and EOF', ',.,.,.,.,.', Buffer.from([0, 128, 255, 65]), Buffer.from([0, 128, 255, 65, 0])],
  ['EOF resets cell', '+,.', '', Buffer.from([0])],
  ['cell underflow', '-.', '', Buffer.from([255])],
  ['cell overflow', '-+.', '', Buffer.from([0])],
  ['pointer wrap underflow', '<+>.<.', '', Buffer.from([0, 1])],
  ['pointer wrap overflow', '+>' + '>'.repeat(65535) + '.', '', Buffer.from([1])],
  ['nested skipped loops', '[[+]]+.', '', Buffer.from([1])],
  ['nested running loops', '++[>++[>+<-]<-]>>.', '', Buffer.from([4])],
  ['shell read escapes', String.raw`\+\+\\+.`, '', Buffer.from([3])],
  ['ignored program arguments', '+.', '', Buffer.from([1]), { programArguments: ['anything', '-b', 'snow ☃'] }],
];
let count = 0;
for (const [name, code, input, expected, extra] of cases) {
  const result = await run(code, input, extra);
  assert.equal(result.type, 'done', name);
  assert.equal(result.code, 0, name);
  assert.deepEqual(result.stdout, expected, name);
  assert.deepEqual(result.stderr, Buffer.alloc(0), name);
  assert.deepEqual(result.truncated, [false, false], name);
  console.log(`PASS ${name}`);
  ++count;
}
for (const code of ['[', ']', '+.[']) {
  const result = await run(code);
  assert.equal(result.type, 'done');
  assert.equal(result.code, 1);
  assert.match(result.stderr.toString(), /Unmatched (opening|closing) bracket/);
  assert.equal(result.stdout.length, 0, 'parse before executing');
  ++count;
}
const deep = await run('['.repeat(100000) + ']'.repeat(100000));
assert.equal(deep.code, 0);
++count;
const capped = await run('+[.]', '', {}, 300);
assert.equal(capped.timeout, true);
const cappedBytes = Buffer.concat(capped.messages.filter(m => m.type === 'stdout').map(m => Buffer.from(m.bytes)));
assert.equal(cappedBytes.length, 128 * 1024);
assert.ok(cappedBytes.every(byte => byte === 1));
++count;
const finiteCapped = await run('.'.repeat(128 * 1024 + 1));
assert.equal(finiteCapped.stdout.length, 128 * 1024);
assert.deepEqual(finiteCapped.truncated, [true, false]);
++count;
for (const extra of [{ language: 'other' }, { options: ['-b'] }, { programArguments: ['x\0y'] }]) {
  assert.equal((await run('+.', '', extra)).type, 'error');
  ++count;
}
console.log(`PASS ${count} Worker checks; imports restricted to ato.write/read_byte`);

const index = process.argv.indexOf('--upstream');
if (index !== -1) {
  const upstream = process.argv[index + 1];
  assert.ok(upstream, '--upstream requires pinned Bash script path');
  const temp = await mkdtemp(join(tmpdir(), 'ato-bf-'));
  try {
    for (const [name, code, input, expected, extra] of cases) {
      await writeFile(join(temp, 'code'), code);
      const result = spawnSync('bash', [upstream, 'code', ...(extra?.programArguments || [])],
        { cwd: temp, input: Buffer.from(input), timeout: 10000, maxBuffer: 1024 * 1024 });
      assert.equal(result.status, 0, `upstream ${name}: ${result.stderr}`);
      assert.deepEqual(result.stdout, expected, `upstream ${name}`);
      console.log(`DIFF PASS ${name}`);
    }
  } finally { await rm(temp, { recursive: true, force: true }); }
  console.log(`PASS ${cases.length} differential checks against ${upstream}`);
}
