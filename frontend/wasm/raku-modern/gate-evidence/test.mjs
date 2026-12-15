import assert from 'node:assert/strict';
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ?? 'playwright-core');
const browser = await chromium.connectOverCDP(process.env.ATO_TEST_CDP);
const base = process.env.ATO_TEST_ORIGIN;
const cases = process.argv.slice(2);
if (!cases.length) cases.push('version', 'hello', 'exit7', 'fd', 'invalid', 'read', 'socket-disabled',
    'dylib-disabled', 'nativecall-disabled', 'thread-disabled', 'fork-disabled', 'debug-disabled');
try {
  console.log('Chromium', browser.version());
  const context = await browser.newContext();
  const page = await context.newPage();
  const seen = new Set();
  const forbidden = [];
  const assets = new Set(['/', '/worker.js', '/moar.js', '/moar.wasm', ...cases.filter(n => n !== 'version').map(n => `/${n === 'debug-disabled' ? 'hello' : n}.moarvm`)]);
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
  for (const name of cases) {
    const closed = page.waitForEvent('worker', { timeout: 5000 }).then(worker =>
      new Promise((resolve, reject) => {
        const deadline = setTimeout(() => reject(Error(`${name} worker did not close`)), 20000);
        worker.once('close', () => { clearTimeout(deadline); resolve(); });
      }));
    const result = await page.evaluate(({ name }) => new Promise((resolve, reject) => {
      const worker = new Worker('/worker.js');
      const timer = setTimeout(() => { worker.terminate(); reject(Error(`${name} timeout`)); }, 20000);
      worker.onmessage = ({ data }) => { clearTimeout(timer); resolve(data); };
      worker.onerror = e => { clearTimeout(timer); worker.terminate(); reject(Error(e.message)); };
      worker.postMessage({ name, args: name === 'debug-disabled' ? ['--debug-port=12345', '/program.moarvm'] : undefined, input: Array.from(new TextEncoder().encode('worker stdin!\n')) });
    }), { name });
    await closed;
    const { stdout, stderr, ...rest } = result;
    const dec = new TextDecoder('utf-8', { fatal: true });
    const item = { ...rest, stdout: dec.decode(Uint8Array.from(stdout)), stderr: dec.decode(Uint8Array.from(stderr)) };
    console.log(JSON.stringify(item));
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
    if (name === 'version') { assert.equal(status, 0); assert.match(stdout, /2026\.11/); assert.equal(stderr, ''); }
    if (name === 'hello') { assert.equal(status, 0); assert.equal(stdout, 'hello from pinned MoarVM bytecode ☕\n'); assert.equal(stderr, ''); }
    if (name === 'exit7') { assert.equal(status, 7); assert.equal(stdout + stderr, ''); }
    if (name === 'fd') { assert.equal(status, 0); assert.match(stdout, /^0\n[3-9]\d*\n$/); assert.equal(stderr, ''); }
    if (name === 'invalid') { assert.notEqual(status, 0); assert.match(stderr, /Bytecode stream shorter than header/); }
    if (name === 'read') {
      assert.equal(status, 0);
      assert.equal(item.inputOffset, 14);
      assert.equal(stdout, 'worker stdin!\nvirtual file: correct bytes\n');
      assert.equal(stderr, '');
    }
    const unsupported = {
      'socket-disabled': /Sockets are unsupported/,
      'dylib-disabled': /Dynamic library loading is unsupported/,
      'nativecall-disabled': /NativeCall is unsupported/,
      'thread-disabled': /Thread startup is unsupported/,
      'fork-disabled': /This platform does not support fork/,
      'debug-disabled': /Debugger sockets are unsupported/,
    };
    if (name in unsupported) { assert.equal(status, 1, name); assert.equal(stdout, '', name); assert.match(stderr, unsupported[name]); }
  }
} finally { await browser.close(); }
