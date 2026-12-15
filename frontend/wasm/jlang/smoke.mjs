// Serve a directory containing wasm/jlang.js and wasm/assets/jlang/.
// ATO_TEST_URL=http://127.0.0.1:8000 node frontend/wasm/jlang/smoke.mjs
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright-core';

const base = new URL(process.env.ATO_TEST_URL || 'http://127.0.0.1:8000/');
if (!base.pathname.endsWith('/')) base.pathname += '/';
const catalog = JSON.parse(await readFile(new URL('../../../languages.json', import.meta.url), 'utf8'));
const browser = process.env.ATO_TEST_CDP
  ? await chromium.connectOverCDP(process.env.ATO_TEST_CDP)
  : await chromium.launch({ executablePath: process.env.ATO_CHROMIUM, chromiumSandbox: true });
try {
  const context = await browser.newContext();
  const requested = [];
  context.on('request', request => requested.push(request.url()));
  const page = await context.newPage();
  await page.goto(base.href);
  async function run(code, { input = [], options = [], programArguments = [] } = {}) {
    return page.evaluate(({ url, code, input, options, programArguments }) => new Promise((resolve, reject) => {
      const worker = new Worker(url);
      const timer = setTimeout(() => { worker.terminate(); reject(Error('J worker timed out')); }, 20000);
      const output = { stdout: [], stderr: [] };
      function finish() { clearTimeout(timer); worker.terminate(); }
      worker.onerror = event => { finish(); reject(Error(event.message)); };
      worker.onmessage = ({ data }) => {
        switch (data.type) {
          case 'stdout': case 'stderr': output[data.type].push(...data.bytes); break;
          case 'error': finish(); reject(Error(data.message)); break;
          case 'done': finish(); resolve({ ...output, code: data.code, truncated: data.truncated }); break;
          default: finish(); reject(Error('Unexpected worker response'));
        }
      };
      worker.postMessage({ language: 'j', code: new TextEncoder().encode(code), input: Uint8Array.from(input),
        options, programArguments, timeout: 20 });
    }), { url: new URL('wasm/jlang.js', base).href, code, input, options, programArguments });
  }
  const decode = bytes => new TextDecoder().decode(Uint8Array.from(bytes));
  const fixture = catalog.j.hello_world;
  const result = await run(fixture.code);
  assert.equal(result.code, 0, decode(result.stderr));
  assert.equal(decode(result.stdout), fixture.output);
  assert.deepEqual(result.stderr, []);
  const io = await run(`echo > 2 { ARGV\necho # > 3 { ARGV\necho 1!:43''\necho a. i. 1!:1 < '/dev/stdin'\necho a. i. 1!:1 < '/ATO/input'\nexit 19`,
    { input: [255, 65, 10], options: ['-norl'], programArguments: ["a'b", ''] });
  assert.equal(io.code, 19, decode(io.stderr));
  assert.deepEqual(io.stderr, []);
  assert.equal(decode(io.stdout), "a'b\n0\n/opt/j\n255 65 10\n255 65 10\n");
  const interactive = await run('', { input: [...Buffer.from(`echo 6 * 7\nexit 11\n`)] });
  assert.equal(interactive.code, 11);
  assert.equal(decode(interactive.stdout), '42\n');
  assert.deepEqual(interactive.stderr, []);
  const error = await run(`2!:0 '"disabled host call"'`);
  assert.match(decode(error.stderr), /domain error/);
  const ffi = await run(`'abs > i i' 15!:0 < _5`);
  assert.match(decode(ffi.stderr), /nonce error/);
  const big = await run(`3 : 0''\nfor. i. 600 do.\n echo 255 # 'x'\nend.\n)`);
  assert.equal(big.stdout.length, 128 * 1024);
  assert.deepEqual(big.truncated, [true, false]);
  const extended = await run(`echo 2x ^ 100`);
  assert.equal(decode(extended.stdout), '1267650600228229401496703205376\n');
  assert.ok(requested.every(url => new URL(url).origin === base.origin && !new URL(url).pathname.includes('/api/')));
  console.log('ok J: catalog fixture, argv, cwd, stdin, exit, disabled host call, output limit and extended integers');
} finally {
  await browser.close();
}
