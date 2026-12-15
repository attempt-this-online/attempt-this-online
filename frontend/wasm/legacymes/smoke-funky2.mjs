// Serve the stager's output and the worker at ATO_TEST_URL; see README.md.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright-core';

const base = new URL(process.env.ATO_TEST_URL || 'http://127.0.0.1:8000/');
assert.equal(base.hostname, '127.0.0.1', 'Run on a private loopback site');
if (!base.pathname.endsWith('/')) base.pathname += '/';
const { funky2: { hello_world: hello } } = JSON.parse(await readFile(new URL('../../../languages.json', import.meta.url), 'utf8'));
const external = process.env.ATO_TEST_CDP;
const browser = external
  ? await chromium.connectOverCDP(external)
  : await chromium.launch({ executablePath: process.env.ATO_CHROMIUM, chromiumSandbox: true });
try {
  const context = await browser.newContext();
  const page = await context.newPage();
  const escaped = [];
  await context.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin === base.origin && !url.pathname.includes('/api/')) return route.continue();
    escaped.push(url.href);
    return route.abort();
  });
  await page.goto(base.href);
  async function execute(spec) {
    const observed = page.waitForEvent('worker');
    const result = page.evaluate(({ spec, workerURL }) => new Promise((resolve, reject) => {
      const worker = new Worker(workerURL);
      const output = { stdout: [], stderr: [] };
      function finish() { clearTimeout(timer); worker.terminate(); }
      const timer = setTimeout(() => { finish(); reject(Error('Worker timed out')); }, 25_000);
      worker.onerror = event => { finish(); reject(Error(event.message)); };
      worker.onmessage = ({ data }) => {
        switch (data.type) {
          case 'stdout': case 'stderr':
            if (!(data.bytes instanceof Uint8Array)) { finish(); reject(Error('Expected byte chunks')); break; }
            output[data.type].push(...data.bytes);
            if (spec.cancel && data.type === 'stdout') { finish(); resolve({cancelled: true, ...output}); }
            break;
          case 'error': finish(); reject(Error(data.message)); break;
          case 'done': {
            finish();
            resolve({ code: data.code, truncated: data.truncated, ...output });
            break;
          }
          default: finish(); reject(Error('Unexpected message'));
        }
      };
      const encode = bytes => typeof bytes === 'string' ? new TextEncoder().encode(bytes) : Uint8Array.from(bytes);
      worker.postMessage({
        language: 'funky2', code: encode(spec.code), input: encode(spec.input ?? ''),
        options: spec.options ?? [], programArguments: spec.arguments ?? [], timeout: 25,
      });
    }), { spec, workerURL: new URL('wasm/legacymes-funky2.js', base).href });
    const worker = await observed;
    await Promise.all([result, new Promise(resolve => {
      if (!page.workers().includes(worker)) resolve();
      else worker.once('close', resolve);
    })]);
    return result;
  }
  const bytes = value => Array.from(Buffer.from(value));
  const okay = stdout => ({code: 0, stdout: bytes(stdout), stderr: [], truncated: [false, false]});
  assert.deepEqual(await execute(hello), okay(hello.output));
  assert.deepEqual(await execute({ code: 'print(arg[0],arg[1],arg[2],arg[3])', arguments: ['', 'é', 'x'] }), okay('/ATO/code\t\té\tx\n'));
  assert.deepEqual(await execute({ code: 'write(io.open("/ATO/input").readall())', input: 'a\0é\n' }), okay('a\0é\n'));
  const syntax = await execute({ code: 'error("deliberate")' });
  assert.equal(syntax.code, 0); // The original CLI catches language errors, logs them and returns zero.
  assert.match(Buffer.from(syntax.stderr).toString(), /ERROR:[\s\S]*deliberate/);
  const missing = await execute({ ...hello, options: ['missing.fnk'] });
  assert.equal(missing.code, 134);
  assert.match(Buffer.from(missing.stderr).toString(), /FileNotFoundException/);
  const limit = 128 * 1024;
  const large = await execute({ code: 'write(io.open("/ATO/input").readall())', input: 'a'.repeat(limit - 1) + 'é' });
  assert.deepEqual(large, { ...okay([...bytes('a'.repeat(limit - 1)), 0xc3]), truncated: [true, false] });
  const largeError = await execute({ code: 'error(io.open("/ATO/input").readall())', input: 'x'.repeat(limit) });
  assert.equal(largeError.stderr.length, limit);
  assert.deepEqual(largeError.truncated, [false, true]);
  const cancelled = await execute({code: 'while 1 { write("x") }', cancel: true});
  assert.equal(cancelled.cancelled, true);
  assert.match(Buffer.from(cancelled.stdout).toString(), /^x+$/);
  assert.deepEqual(await execute(hello), okay(hello.output));
  assert.deepEqual(escaped, []);
  await context.close();
  console.log('ok funky2 (catalog, argv, input, language error, missing file, byte output cap, cancellation after output, fresh worker, loopback only)');
} finally {
  await browser.close();
}
