import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import http from 'node:http';
import path from 'node:path';
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ?? 'playwright-core');
const root = path.resolve(process.env.ATO_RAKU_SITE);
const base = '/base/';
const asset = `${base}wasm/assets/raku/`;
const workerPath = `${base}wasm/raku.js`;
const inputNames = readFileSync(path.join(root, asset, 'members.txt'), 'utf8').trim().split('\n');
const allowed = new Set([base, workerPath, ...['members.txt', 'moar.js', 'moar.wasm',
  ...inputNames.map(x => `runtime/${x}`)].map(x => asset + x)]);
const requests = [];
let redirect = null;
const server = http.createServer((req, res) => {
  requests.push(req.url);
  res.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'self' blob: 'wasm-unsafe-eval'; worker-src 'self'; connect-src 'self'");
  if (req.url === base) { res.end('<title>Raku product smoke</title>'); return; }
  if (!allowed.has(req.url)) { res.writeHead(404).end(); return; }
  if (redirect?.from === req.url) { res.writeHead(302, { Location: redirect.to }).end(); return; }
  const mime = req.url.endsWith('.js') ? 'text/javascript' : req.url.endsWith('.wasm') ? 'application/wasm' : 'application/octet-stream';
  res.writeHead(200, { 'Content-Type': mime }).end(readFileSync(path.join(root, req.url)));
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const origin = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.connectOverCDP(process.env.ATO_TEST_CDP);
try {
  const context = await browser.newContext();
  const unexpected = [];
  await context.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin === origin && allowed.has(url.pathname) && !url.search) return route.continue();
    unexpected.push(url.href);
    return route.abort();
  });
  await context.routeWebSocket('**/*', ws => { unexpected.push(ws.url()); ws.close(); });
  const page = await context.newPage();
  await page.goto(origin + base);
  assert.equal(await page.evaluate(() => typeof SharedArrayBuffer), 'undefined');
  async function execute(source, options = [], args = [], input = [], cancel = false) {
    const closed = page.waitForEvent('worker', { timeout: 5000 }).then(worker =>
      new Promise((resolve, reject) => {
        const deadline = setTimeout(() => reject(Error('Worker did not terminate')), 30000);
        worker.once('close', () => { clearTimeout(deadline); resolve(); });
      }));
    const response = await page.evaluate(({ source, options, args, input, cancel, workerPath }) => new Promise((resolve, reject) => {
      const worker = new Worker(workerPath);
      const stdout = [], stderr = [];
      const timer = setTimeout(() => { worker.terminate(); reject(Error('Raku smoke timeout')); }, 26000);
      worker.onerror = e => { clearTimeout(timer); worker.terminate(); reject(Error(e.message)); };
      worker.onmessage = ({ data: msg }) => {
        if (msg.type === 'stdout') {
          stdout.push(...msg.bytes);
          if (cancel) { clearTimeout(timer); worker.terminate(); resolve({ cancelled: true, stdout, stderr }); }
        } else if (msg.type === 'stderr') stderr.push(...msg.bytes);
        else if (msg.type === 'done') {
          clearTimeout(timer);
          resolve({ ...msg, stdout, stderr });
        } else {
          clearTimeout(timer); worker.terminate(); reject(Error(`unexpected ${JSON.stringify(msg)}`));
        }
      };
      worker.postMessage({ language: 'raku', code: new TextEncoder().encode(source), input: Uint8Array.from(input),
        options, programArguments: args, timeout: 25 });
    }), { source, options, args, input, cancel, workerPath });
    await closed;
    return { ...response, out: Buffer.from(response.stdout).toString(), err: Buffer.from(response.stderr).toString() };
  }
  const { raku: { hello_world: catalog } } = JSON.parse(readFileSync(process.env.ATO_LANGUAGE_CATALOG, 'utf8'));
  let r = await execute(catalog.code);
  assert.equal(r.code, 0, r.err); assert.equal(r.out, catalog.output); assert.equal(r.err, '');
  console.log('ok original ATO catalog fixture from staged Worker');
  const raw = [255, 0, 10, 128, 254];
  r = await execute('say $*RAKU.compiler, " / ", $*VM.version; say $*CWD; print @*ARGS.raku; "file".IO.spurt("data"); $*OUT.write($*IN.read(5)); $*ERR.write(Buf.new(0,255)); exit 7;', [], ['', 'two words', 'π'], raw);
  assert.equal(r.code, 7);
  assert.equal(Buffer.from(r.stdout.slice(0, -5)).toString(), 'rakudo (2026.11) / v2026.11\n"/ATO/context".IO\n["", "two words", "π"]');
  assert.deepEqual(r.stdout.slice(-5), raw); assert.deepEqual(r.stderr, [0, 255]);
  assert.deepEqual(r.truncated, [false, false]);
  r = await execute('say "file".IO.e; say "x" x 140000; $*ERR.print("y" x 140000);');
  assert.equal(r.code, 0); assert.match(r.out, /^False\nx+$/); assert.match(r.err, /^y+$/);
  assert.equal(r.stdout.length, 131072); assert.equal(r.stderr.length, 131072);
  assert.deepEqual(r.truncated, [true, true]);
  r = await execute('print "x" x 131072; $*ERR.print("y" x 131072);');
  assert.equal(r.code, 0); assert.equal(r.stdout.length, 131072); assert.equal(r.stderr.length, 131072);
  assert.deepEqual(r.truncated, [false, false]);
  console.log('ok binary fd I/O, argv, exit 7, isolation, cap overflow and exact-cap boundaries');
  r = await execute('class A { method f() { 1 } }; say A.new.f;', ['-c']);
  assert.equal(r.code, 0); assert.equal(r.out, 'Syntax OK\n');
  r = await execute('say ! fooo');
  assert.equal(r.code, 1); assert.equal(r.out, ''); assert.match(r.err, /Undeclared routine:\s+fooo used at line 1/);
  console.log('ok -c and real diagnostics');
  for (const [source, expected] of [
    ["run 'echo', 'SHOULD NOT RUN';", /Cannot atomic load from an integer lexical not of the machine.s native size/],
    ["IO::Socket::INET.new(:host<127.0.0.1>, :port(9));", /Sockets are unsupported/],
    ["start { say 'SHOULD NOT RUN'; };", /Cannot atomic load from an integer lexical not of the machine.s native size/],
  ]) {
    r = await execute(source);
    console.log('denial:', r.code, r.err.split('\n')[0]);
    assert.equal(r.code, 1, r.err); assert.equal(r.out, ''); assert.match(r.err, expected);
  }
  console.log('ok process, socket and concurrency denial');
  r = await execute('say "ready"; loop { }', [], [], [], true);
  assert.equal(r.cancelled, true); assert.equal(r.out, 'ready\n');
  r = await execute(catalog.code);
  assert.equal(r.code, 0); assert.equal(r.out, catalog.output);
  console.log('ok main-thread termination of a running Worker and succeeding fresh run');
  for (const [from, to] of [
    [asset + 'moar.js', origin + '/not-an-asset'],
    [asset + 'members.txt', 'http://127.0.0.1:1/not-an-asset'],
  ]) {
    redirect = { from, to };
    r = await execute(catalog.code);
    assert.equal(r.code, 1); assert.equal(r.out, ''); assert.match(r.err, /Failed to fetch/);
  }
  assert.deepEqual(unexpected, []);
  assert.deepEqual([...new Set(requests)].sort(), [...allowed].sort());
  console.log('ok both same-origin and cross-origin redirects refused; only expected requests');
  console.log(`Chromium ${browser.version()}; ${requests.length} HTTP requests across the matrix`);
} finally {
  await browser.close();
  await new Promise(resolve => server.close(resolve));
}
