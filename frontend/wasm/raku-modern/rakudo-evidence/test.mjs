import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ?? 'playwright-core');
const browser = await chromium.connectOverCDP(process.env.ATO_TEST_CDP);
const base = process.env.ATO_TEST_ORIGIN;
const cases = JSON.parse(readFileSync(new URL('./cases.json', import.meta.url), 'utf8'));
const { raku: { hello_world: catalog } } = JSON.parse(readFileSync(process.env.ATO_LANGUAGE_CATALOG, 'utf8'));
const entries = Object.entries({ catalog: { source: catalog.code }, ...cases });
const members = readFileSync(new URL('./members.txt', import.meta.url), 'utf8').trim().split('\n');
try {
  console.log('Chromium', browser.version());
  const context = await browser.newContext();
  const page = await context.newPage();
  const seen = new Set();
  const forbidden = [];
  const assets = new Set(['/', '/worker.js', '/moar.js', '/moar.wasm', '/members.txt',
    ...members.map(n => `/runtime/${n}`)]);
  await context.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin === base && !url.search && assets.has(url.pathname)) {
      seen.add(url.pathname);
      return route.continue();
    }
    forbidden.push(url.href);
    return route.abort();
  });
  await context.routeWebSocket('**/*', ws => { forbidden.push(ws.url()); ws.close(); });
  await page.goto(base);
  const results = [];
  for (const [name, { source, args = [], input = [], options = [] }] of entries) {
    const closed = page.waitForEvent('worker', { timeout: 5000 }).then(worker =>
      new Promise((resolve, reject) => {
        const deadline = setTimeout(() => reject(Error(`${name} worker did not close`)), 60000);
        worker.once('close', () => { clearTimeout(deadline); resolve(); });
      }));
    const result = await page.evaluate(({ name, source, args, input, options }) => new Promise((resolve, reject) => {
      const worker = new Worker('/worker.js');
      const timer = setTimeout(() => { worker.terminate(); reject(Error(`${name} timeout`)); }, 60000);
      worker.onmessage = ({ data }) => { clearTimeout(timer); resolve(data); };
      worker.onerror = e => { clearTimeout(timer); worker.terminate(); reject(Error(e.message)); };
      worker.postMessage({ name, args, source, input, options });
    }), { name, args, source, input, options });
    await closed;
    const { stdout, stderr, ...rest } = result;
    const item = { ...rest, stdout: Buffer.from(stdout).toString('utf8'), stderr: Buffer.from(stderr).toString('utf8'),
      outBytes: stdout, errBytes: stderr };
    console.log(JSON.stringify({ ...rest, stdout: item.stdout, stderr: item.stderr,
      outTail: stdout.slice(-5), errTail: stderr.slice(-5) }));
    results.push(item);
  }
  console.log('HTTP requests:', [...seen].sort().join(' '));
  assert.deepEqual(forbidden, []);
  assert.deepEqual([...seen].sort(), [...assets].sort());
  for (const item of results) {
    const { name, status, stdout, stderr } = item;
    assert.equal(item.error, undefined, name);
    assert.equal(item.instantiations, 1, name);
    assert.equal(item.sab, 'undefined', name);
    if (name === 'catalog') {
      assert.equal(status, 0); assert.equal(stdout, catalog.output); assert.equal(stderr, '');
    }
    if (name === 'byte-io') {
      assert.equal(status, 7);
      assert.equal(Buffer.from(item.outBytes.slice(0, -5)).toString(),
        'rakudo (2026.11) / v2026.11\n"/ATO/context".IO\n["", "two words", "π"]');
      assert.deepEqual(item.outBytes.slice(-5), cases['byte-io'].input);
      assert.deepEqual(item.errBytes, [0, 255]);
    }
    if (name === 'isolation') { assert.equal(status, 0); assert.equal(stdout, 'False\n'); assert.equal(stderr, ''); }
    if (name === 'compile-only') { assert.equal(status, 0); assert.equal(stdout, 'Syntax OK\n'); assert.equal(stderr, ''); }
    if (name === 'diagnostic') {
      assert.equal(status, 1); assert.equal(stdout, ''); assert.match(stderr, /Undeclared routine:\s+fooo used at line 1/);
    }

  }
} finally { await browser.close(); }
