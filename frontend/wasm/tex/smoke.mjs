// Serve frontend/public (or any staging directory with the matching wasm/ subtree).
// ATO_TEST_URL=http://127.0.0.1:8000/ ATO_TEST_CDP=http://127.0.0.1:9222 node frontend/wasm/tex/smoke.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { chromium } from 'playwright-core';

const base = new URL(process.env.ATO_TEST_URL || 'http://127.0.0.1:8000/');
if (!base.pathname.endsWith('/')) base.pathname += '/';
const endpoint = process.env.ATO_TEST_CDP;
const browser = endpoint
  ? await chromium.connectOverCDP(endpoint)
  : await chromium.launch({ executablePath: process.env.ATO_CHROMIUM, chromiumSandbox: true });
try {
  const context = await browser.newContext();
  const escaped = [];
  await context.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin === base.origin && !url.pathname.includes('/api/')) return route.continue();
    escaped.push(url.href);
    return route.abort();
  });
  const page = await context.newPage();
  await page.goto(base.href);
  function run(code, { input = [], options = [], args = [] } = {}) {
    return page.evaluate(({ code, input, options, args, workerURL }) => new Promise((resolve, reject) => {
      const worker = new Worker(workerURL);
      const stdout = [], stderr = [];
      function finish() { clearTimeout(timer); worker.terminate(); }
      const timer = setTimeout(() => { finish(); reject(Error('TeX worker timed out')); }, 10_000);
      worker.onerror = event => { finish(); reject(Error(event.message)); };
      worker.onmessage = ({ data }) => {
        switch (data.type) {
          case 'stdout': stdout.push(...data.bytes); break;
          case 'stderr': stderr.push(...data.bytes); break;
          case 'done': finish(); resolve({ code: data.code, stdout, stderr, truncated: data.truncated }); break;
          case 'error': finish(); reject(Error(data.message)); break;
          default: finish(); reject(Error(`Unknown message: ${data.type}`));
        }
      };
      worker.postMessage({ language: 'tex', code: new TextEncoder().encode(code), input: Uint8Array.from(input),
        options, programArguments: args, timeout: 10 });
    }), { code, input, options, args, workerURL: new URL('wasm/tex.js', base).href });
  }
  const fixture = JSON.parse(readFileSync(new URL('../../../languages.json', import.meta.url))).tex.hello_world;
  const text = bytes => new TextDecoder().decode(Uint8Array.from(bytes));
  const hello = await run(fixture.code);
  assert.equal(hello.code, 0, text(hello.stderr));
  assert.equal(text(hello.stdout), fixture.output, text(hello.stderr));
  assert.match(text(hello.stderr), /This is TeX, Version 3\.141592653 \(Web2C 2024\)/);
  assert.match(text(hello.stderr), /tex4ht\.c/);
  assert.deepEqual(hello.truncated, [false, false]);
  const ascii = text => Array.from(new TextEncoder().encode(text));
  const macro = await run(String.raw`line{\bf Calculated: \number\answer}\end`, {
    input: ascii(String.raw`\newcount\answer \answer=40 \advance\answer by 2 \center`), args: ['-hV'],
  });
  assert.equal(macro.code, 0, text(macro.stderr));
  assert.match(text(macro.stdout), /Calculated: 42/);
  assert.match(text(macro.stderr), /\/ATO\/context\/tex\.dvi\s+-hV/);

  const texFails = await run(String.raw`\UnknownCommand ${fixture.code}`);
  assert.match(text(texFails.stderr), /Undefined control sequence/);
  assert.equal(texFails.code, 0, text(texFails.stderr));
  assert.equal(text(texFails.stdout), fixture.output);

  const dviMoved = await run(fixture.code, { options: ['-jobname=other'] });
  assert.equal(dviMoved.code, 1, text(dviMoved.stderr));
  assert.match(text(dviMoved.stderr), /Output written on other\.dvi/);
  assert.match(text(dviMoved.stderr), /Can't find\/open file .*tex\.dvi/);
  assert.match(text(dviMoved.stderr), /cat: \/ATO\/context\/tex\.html: No such file or directory/);
  assert.equal(dviMoved.stdout.length, 0);

  // TeX can create tex.html itself; the wrapper still cats it when DVI is absent.
  const noisy = await run(String.raw`
    \newwrite\result \immediate\openout\result=tex.html
    \newcount\i \i=0
    \loop
      \immediate\write\result{0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef}
      \immediate\write16{0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef}
      \advance\i by 1
    \ifnum\i<2048 \repeat
    \immediate\closeout\result \end`);
  assert.equal(noisy.code, 1);
  assert.equal(noisy.stdout.length, 128 * 1024);
  assert.equal(noisy.stderr.length, 128 * 1024);
  assert.deepEqual(noisy.truncated, [true, true]);
  assert.match(text(noisy.stdout), /^0123456789abcdef/);
  assert.deepEqual(escaped, [], 'No code execution endpoint or third-party asset requests');
  console.log('ok TeX/tex4ht browser worker: fixture, options/argv, two-stage status, context and truncation');
  await context.close();
} finally {
  await browser.close();
}
