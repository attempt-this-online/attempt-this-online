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
  const observed = [];
  context.on('request', request => observed.push(request.url()));
  const page = await context.newPage();
  await page.goto(base.href);
  async function run(code, input = '', options = [], args = [], stop = false) {
    return page.evaluate(({ url, code, input, options, args, stop }) => new Promise((resolve, reject) => {
      const worker = new Worker(url);
      const stdout = [], stderr = [];
      const timer = setTimeout(() => { finish(); reject(Error('Picat did not respond')); }, 10_000);
      function finish() { clearTimeout(timer); worker.terminate(); }
      worker.onerror = event => { finish(); reject(Error(event.message)); };
      worker.onmessage = ({ data }) => {
        switch (data.type) {
          case 'stdout':
            stdout.push(...data.bytes);
            if (stop) { finish(); resolve({ stopped: true }); }
            break;
          case 'stderr': stderr.push(...data.bytes); break;
          case 'error': finish(); reject(Error(data.message)); break;
          case 'done': {
            finish();
            const decode = bytes => Array.isArray(input) ? bytes : new TextDecoder().decode(Uint8Array.from(bytes));
            resolve({ code: data.code, stdout: decode(stdout), stderr: decode(stderr), truncated: data.truncated });
            break;
          }
          default: finish(); reject(Error('Unexpected message'));
        }
      };
      const encode = text => typeof text === 'string' ? new TextEncoder().encode(text) : Uint8Array.from(text);
      worker.postMessage({ language: 'picat', code: encode(code), input: encode(input), options, programArguments: args, timeout: 10 });
    }), { url: new URL('wasm/special-picat.js', base).href, code, input, options, args, stop });
  }
  const success = stdout => ({ code: 0, stdout, stderr: '', truncated: [false, false] });
  assert.deepEqual(await run(catalog.picat.hello_world.code), success('Hello, World!'));
  assert.deepEqual(await run('main(Args) => printf("%s|%w", read_line(), Args).', 'abc\n', [], ['', 'x', 'two words']), success('abc|[[],x,two words]'));
  assert.deepEqual(await run('main => write_byte([read_byte(), read_byte(), read_byte()]).', [0, 255, 128]),
    { code: 0, stdout: [0, 255, 128], stderr: [], truncated: [false, false] });
  assert.deepEqual(await run('main => println(42).', '', ['--version']), success('Picat version 3.6#8\n'));
  assert.deepEqual(await run('import cp.\nmain => X :: 1..9, X #= 4, solve([X]), println(X).'), success('4\n'));
  assert.deepEqual(await run('main => println(2**100).'), success('1267650600228229401496703205376\n'));
  assert.deepEqual(await run('import os.\nmain => println(cwd()).'), success('/ATO/context\n'));
  const error = await run('main => printf(stderr, "oops\\n"), missing_predicate.');
  assert.equal(error.code, 1);
  assert.match(error.stderr, /^oops\n/);
  assert.match(error.stdout + error.stderr, /Undefined procedure: missing_predicate\/0/);
  const caps = await run('main => foreach (_ in 1..131073) print(stdout, x), print(stderr, y) end.');
  assert.deepEqual(caps, { code: 0, stdout: 'x'.repeat(131072), stderr: 'y'.repeat(131072), truncated: [true, true] });
  assert.deepEqual(await run('main => while (true) do println("working") end.', '', [], [], true), { stopped: true });
  assert.deepEqual(await run('main => println("fresh run").'), success('fresh run\n'));
  assert.ok(observed.length >= 2);
  assert.ok(observed.every(url => new URL(url).origin === base.origin && !new URL(url).pathname.includes('/api/')));
  console.log('ok Picat fixture, text/binary stdin, empty argv, options, cp, bigint, cwd, exit/diagnostics, byte caps, termination and fresh run');
  await context.close();
} finally {
  await browser.close();
}
