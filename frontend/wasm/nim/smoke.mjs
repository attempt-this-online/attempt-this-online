// Serve a static tree with wasm/nim-wasi.js, wasm/wasi-host.js, and Nim/Clang assets.
// ATO_TEST_URL=http://127.0.0.1:8000 ATO_TEST_CDP=http://127.0.0.1:9222 node frontend/wasm/nim/smoke.mjs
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
  const page = await context.newPage();
  const escaped = [];
  page.on('request', request => {
    const url = new URL(request.url());
    if (url.origin !== base.origin || url.pathname.includes('/api/')) escaped.push(request.url());
  });
  await page.goto(base.href);
  const execute = (code, input = '', programArguments = [], options = []) => page.evaluate(
    ({ url, code, input, options, programArguments }) => new Promise((resolve, reject) => {
      const worker = new Worker(url);
      const timer = setTimeout(() => { worker.terminate(); reject(Error('Nim timed out')); }, 25_000);
      const out = [], err = [];
      function finish() { clearTimeout(timer); worker.terminate(); }
      worker.onerror = event => { finish(); reject(Error(event.message)); };
      worker.onmessage = ({ data }) => {
        switch (data.type) {
          case 'stdout': out.push(...data.bytes); break;
          case 'stderr': err.push(...data.bytes); break;
          case 'error': finish(); reject(Error(data.message)); break;
          case 'done': {
            finish();
            const decode = bytes => new TextDecoder().decode(Uint8Array.from(bytes));
            resolve({ code: data.code, stdout: decode(out), stderr: decode(err), truncated: data.truncated });
            break;
          }
          default: finish(); reject(Error('Unexpected message'));
        }
      };
      const encode = value => new TextEncoder().encode(value);
      worker.postMessage({ language: 'nim', code: encode(code), input: encode(input), options, programArguments, timeout: 25 });
    }), { url: new URL('wasm/nim-wasi.js', base).href, code, input, options, programArguments });

  const fixture = catalog.nim.hello_world;
  const hello = await execute(fixture.code, fixture.input, fixture.arguments, fixture.options);
  assert.equal(hello.code, 0, hello.stderr);
  assert.equal(hello.stdout, fixture.output);
  assert.deepEqual(hello.truncated, [false, false]);
  console.log('ok Nim catalog fixture');

  const args = await execute(`import os
when not defined(smoke): {.error: "missing define".}
echo stdin.readLine(), " ", paramStr(1)
stderr.writeLine("virtual file: ", fileExists("/ATO/input"))
quit 7`, 'test\n', ['hé y'], ['-d:smoke']);
  assert.equal(args.code, 7, args.stderr);
  assert.equal(args.stdout, 'test hé y\n');
  assert.equal(args.stderr, 'virtual file: true\n');
  console.log('ok Nim stdin, argv, options, stdlib, stderr, VFS and exit status');

  const error = await execute('echo noSuchIdentifier');
  assert.equal(error.code, 1);
  assert.match(error.stderr, /undeclared identifier.*noSuchIdentifier/);
  const flag = await execute(fixture.code, '', [], ['--run']);
  assert.equal(flag.code, 1);
  assert.match(flag.stderr, /Unsupported browser Nim option/);
  console.log('ok Nim compile diagnostics and unsupported option rejection');

  const long = await execute(`import strutils
stdout.write repeat('a', 140000)
stderr.write repeat('b', 140000)`);
  assert.equal(long.code, 0, long.stderr);
  assert.equal(long.stdout, 'a'.repeat(128 * 1024));
  assert.equal(long.stderr, 'b'.repeat(128 * 1024));
  assert.deepEqual(long.truncated, [true, true]);
  console.log('ok Nim byte caps');
  assert.deepEqual(escaped, []);
  await context.close();
} finally {
  await browser.close();
}
