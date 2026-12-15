// Run against your own local copy of the exact 2019 experimental binary. See README.md.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { chromium } from '../../node_modules/playwright-core/index.mjs';

const dir = process.argv[2];
assert.ok(dir, 'Usage: node frontend/wasm/julia/probe.mjs /path/to/local/package');
const assets = new Map([
  ['/', ['text/html', Buffer.from('<!doctype html><title>Julia legacy runtime probe</title>')]],
  ['/probe-worker.js', ['text/javascript', await readFile(new URL('./probe-worker.js', import.meta.url))]],
]);
for (const [name, type, sha] of [
  ['julia.js', 'text/javascript', '729bebdacd0243b760360c1b9c6c18735db3c85b9047d8cb2ed63d4801a4fb7f'],
  ['julia.data', 'application/octet-stream', '8e9347b29cb8b4301cf40fdc4e1f4bdc51a7f06f3f12958fbd2730fba2ba38b1'],
  ['julia.wasm', 'application/wasm', '027467183dff7f2e91574da93dbd1ea82f6875be1636d786212bb3c1b3538d45'],
]) {
  const bytes = await readFile(join(dir, name));
  assert.equal(createHash('sha256').update(bytes).digest('hex'), sha, `${name} SHA-256`);
  assets.set(`/${name}`, [type, bytes]);
}
const server = createServer((request, response) => {
  const asset = assets.get(request.url);
  if (!asset || request.method !== 'GET') return response.writeHead(404).end();
  response.writeHead(200, {
    'Content-Type': asset[0],
    'Content-Security-Policy': "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; connect-src 'self'",
  }).end(asset[1]);
});
await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
let browser;
try {
  browser = process.env.ATO_TEST_CDP
    ? await chromium.connectOverCDP(process.env.ATO_TEST_CDP)
    : await chromium.launch({executablePath: process.env.ATO_CHROMIUM, chromiumSandbox: true});
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  const { hello_world: hello } = JSON.parse(await readFile(new URL('../../../languages.json', import.meta.url), 'utf8')).julia;
  const run = (code, options = {}) => page.evaluate(q => new Promise((resolve, reject) => {
    const worker = new Worker('/probe-worker.js');
    const timer = setTimeout(() => { finish(); reject(Error('Julia probe timed out')); }, 25_000);
    function finish() { clearTimeout(timer); worker.terminate(); }
    const stdout = [], stderr = [];
    worker.onerror = e => { finish(); reject(Error(e.message)); };
    worker.onmessage = ({ data }) => {
      if (data.type === 'stdout') stdout.push(data.bytes);
      else if (data.type === 'stderr') stderr.push(data.bytes);
      else {
        finish();
        if (data.type === 'error') reject(Error(data.message));
        else resolve({ ...data, stdout: stdout.flatMap(bytes => [...bytes]), stderr: stderr.flatMap(bytes => [...bytes]) });
      }
    };
    worker.postMessage({ ...q, code: new TextEncoder().encode(q.code), input: Uint8Array.from(q.input) });
  }), {code, input: [], programArguments: [], options: [], ...options});
  const helloResult = await run(hello.code);
  assert.deepEqual(helloResult, {type: 'done', code: 0, stdout: [...Buffer.from(hello.output)], stderr: [], truncated: [false, false]});
  console.log('ok original Julia catalog fixture');
  const cli = await run(`
@assert string(VERSION) == "1.3.0-DEV.560"
@assert Base.GIT_VERSION_INFO.commit == "42fc4fbd74e30fd66f44e8b8d324ef5376769b6d"
@assert Sys.WORD_SIZE == 32
@assert ARGS == ["", "-x", "雪"]
@assert PROGRAM_FILE == (@__FILE__) == "/ATO/code"
@assert pwd() == "/ATO/context" && ENV["HOME"] == "/ATO/home"
@assert read("/ATO/input") == UInt8[0, 255, 10]
write(stdout, read(stdin)); write(stderr, UInt8[195, 169]); exit(7)
`, {programArguments: ['', '-x', '雪'], input: [0, 255, 10]});
  assert.deepEqual(cli, {type: 'done', code: 7, stdout: [0, 255, 10], stderr: [195, 169], truncated: [false, false]});
  console.log('ok Julia version, ABI, argv, VFS, byte streams and explicit exit');
  const cap = await run('for _ in 1:140000; write(stdout, UInt8(65)); write(stderr, UInt8(66)); end');
  assert.equal(cap.code, 0);
  assert.deepEqual(cap.truncated, [true, true]);
  assert.equal(cap.stdout.length, 128 * 1024);
  assert.equal(cap.stderr.length, 128 * 1024);
  assert.ok(cap.stdout.every(byte => byte === 65) && cap.stderr.every(byte => byte === 66));
  console.log('ok per-stream 128 KiB caps');
  const stdlib = await run('using LinearAlgebra');
  assert.equal(stdlib.code, 1);
  assert.match(Buffer.from(stdlib.stderr).toString(), /Package LinearAlgebra not found/);
  console.log('ok expected absent standard library');
  await assert.rejects(run('print(1)', {options: ['--version']}), /does not implement Julia CLI options/);
  await context.close();
} finally {
  try { await browser?.close(); } finally { server.close(); }
}
