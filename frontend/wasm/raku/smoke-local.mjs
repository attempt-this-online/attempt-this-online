import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright-core';

const url = new URL(process.env.ATO_TEST_URL || 'http://127.0.0.1:8673/');
assert.equal(url.hostname, '127.0.0.1', 'Run against the loopback probe');
const catalog = JSON.parse(await readFile(new URL('../../../languages.json', import.meta.url), 'utf8'));
const allowed = new Set(['', 'wasm/raku.js', ...['js', 'wasm', 'data'].map(ext => `wasm/assets/raku/moar.${ext}`)]
  .map(name => new URL(name, url).href));
const browser = process.env.ATO_TEST_CDP
  ? await chromium.connectOverCDP(process.env.ATO_TEST_CDP)
  : await chromium.launch({ executablePath: process.env.ATO_CHROMIUM, chromiumSandbox: true });
try {
  const context = await browser.newContext();
  const unexpected = [];
  await context.route('**/*', request => {
    if (allowed.has(request.request().url())) return request.continue();
    unexpected.push(request.request().url());
    return request.abort();
  });
  const page = await context.newPage();
  await page.goto(url.href);
  async function execute(code, input = [], options = [], args = []) {
    const result = await page.evaluate(({ code, input, options, args }) => new Promise((resolve, reject) => {
      const worker = new Worker('wasm/raku.js');
      const timer = setTimeout(() => { worker.terminate(); reject(Error('Timed out')); }, 25_000);
      const out = [], err = [];
      function finish() { clearTimeout(timer); worker.terminate(); }
      worker.onerror = event => { finish(); reject(Error(event.message)); };
      worker.onmessage = ({ data }) => {
        switch (data.type) {
          case 'stdout': out.push(...data.bytes); break;
          case 'stderr': err.push(...data.bytes); break;
          case 'done': finish(); resolve({ code: data.code, truncated: data.truncated, out, err }); break;
          default: finish(); reject(Error(data.message || 'Unexpected worker message'));
        }
      };
      worker.postMessage({ language: 'raku', code: new TextEncoder().encode(code), input: Uint8Array.from(input),
        options, programArguments: args, timeout: 25 });
    }), { code, input, options, args });
    return { ...result, stdout: Buffer.from(result.out).toString('utf8'), stderr: Buffer.from(result.err).toString('utf8') };
  }
  const fixture = catalog.raku.hello_world;
  let r = await execute(fixture.code);
  assert.equal(r.stdout, fixture.output);
  assert.equal(r.stderr, '');
  assert.equal(r.code, 0);
  console.log('ok original ATO catalog fixture');
  const bytes = [255, 0, 10, 128, 254];
  r = await execute('say $*RAKU.compiler, " / ", $*VM.version; say $*CWD; print @*ARGS.raku; "file".IO.spurt("data"); $*OUT.write($*IN.read(5)); $*ERR.write(Buf.new(0,255)); exit 7;', bytes, [], ['', 'two words', 'π']);
  assert.equal(Buffer.from(r.out.slice(0, -5)).toString(), 'rakudo (2026.05) / v2026.04.26.gf.2.e.25.d.78.d\n"/ATO/context".IO\n["", "two words", "π"]');
  assert.deepEqual(r.out.slice(-5), bytes);
  assert.deepEqual(r.err, [0, 255]);
  assert.equal(r.code, 7);
  r = await execute('say "file".IO.e; say "x" x 140000; $*ERR.print("y" x 140000);');
  assert.match(r.stdout, /^False\nx+$/);
  assert.match(r.stderr, /^y+$/);
  assert.equal(r.out.length, 131072);
  assert.equal(r.err.length, 131072);
  assert.deepEqual(r.truncated, [true, true]);
  console.log('ok byte stdio, argv, exit code, fresh filesystem, and both output caps');
  r = await execute('class A { method f() { 1 } }; say A.new.f;', [], ['-c']);
  assert.equal(r.stdout, 'Syntax OK\n');
  assert.equal(r.code, 0);
  r = await execute('say ! fooo');
  assert.equal(r.stdout, '');
  assert.match(r.stderr, /Undeclared routine:\s+fooo used at line 1/);
  assert.equal(r.code, 1);
  assert.deepEqual(unexpected, []);
  console.log('ok options and diagnostics; no non-asset requests');
  await context.close();
} finally {
  await browser.close();
}
