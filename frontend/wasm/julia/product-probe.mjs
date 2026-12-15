// Private transport and Worker-CSP test. It runs the actual ATO runLocal() implementation.
import assert from 'node:assert/strict';
import { createReadStream } from 'node:fs';
import { readFile, readdir, stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join, basename } from 'node:path';
import { gzipSync } from 'node:zlib';
import { chromium } from '../../node_modules/playwright-core/index.mjs';
import ts from '../../node_modules/typescript/lib/typescript.js';

const assetDir = process.argv[2];
assert.ok(assetDir, 'Usage: node frontend/wasm/julia/product-probe.mjs /path/to/private-versioned-leaf');
const version = basename(assetDir);
const worker = await readFile(new URL('../../public/wasm/julia.js', import.meta.url));
const source = await readFile(new URL('../../lib/api.ts', import.meta.url), 'utf8');
const modes = ['enforced', 'missing', 'report', 'enforced-page-only', 'allow-self', 'allow-external'];
const apiFor = mode => ts.transpileModule(source.replace(/^import registry .*;$/m,
  'const registry = {julia: {worker: "julia", options: false, requiresIsolation: false}};')
  .replace("process.env.NEXT_PUBLIC_BASE_PATH || ''", JSON.stringify('/' + mode)), {
  compilerOptions: {target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022},
}).outputText;
const apis = new Map(modes.map(mode => [mode, apiFor(mode)]));
const scriptPolicy = "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'none'";
const policy = `${scriptPolicy}; connect-src 'none'`;
const fileNames = await readdir(assetDir);
const assets = new Map(await Promise.all(fileNames.map(async file =>
  [file, {path: join(assetDir, file), length: (await stat(join(assetDir, file))).size}])));
const requests = [];
const received = [];
const server = createServer((req, res) => {
  requests.push(req.url);
  const [, mode, ...bits] = req.url.split('/');
  if (!modes.includes(mode) || req.method !== 'GET') return res.writeHead(404).end();
  const path = bits.join('/');
  const headers = {'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff'};
  if (!path) {
    if (mode === 'enforced-page-only') headers['Content-Security-Policy'] = "script-src 'self'; worker-src 'self'; connect-src 'none'";
    return res.writeHead(200, {...headers, 'Content-Type': 'text/html'}).end('<!doctype html><title>Private ATO Julia product probe</title>');
  }
  if (path === 'api.mjs') return res.writeHead(200, {...headers, 'Content-Type': 'text/javascript'}).end(apis.get(mode));
  if (path === 'wasm/julia.js') {
    if (mode === 'enforced') headers['Content-Security-Policy'] = policy;
    if (mode === 'report') headers['Content-Security-Policy-Report-Only'] = policy;
    if (mode === 'allow-external') headers['Content-Security-Policy'] = `${scriptPolicy}; connect-src https://example.invalid`;
    if (mode === 'allow-self') headers['Content-Security-Policy'] = `${scriptPolicy}; connect-src 'self'`;
    return res.writeHead(200, {...headers, 'Content-Type': 'text/javascript'}).end(worker);
  }
  const leaf = `wasm/assets/julia/${version}/`;
  const asset = path.startsWith(leaf) && assets.get(path.slice(leaf.length));
  if (!asset) return res.writeHead(404).end();
  const name = path.slice(leaf.length);
  if (name.endsWith('.txt')) {
    res.writeHead(200, {...headers, 'Content-Type':'text/plain', 'Content-Length': asset.length});
    return createReadStream(asset.path).pipe(res);
  }
  // Static production-style HTTP compression; data itself is independently gzipped.
  // Build once on first use; no source is ever posted to this server.
  const send = async () => {
    const compressed = asset.httpGzip ??= gzipSync(await readFile(asset.path));
    received.push({mode, name, bytes: compressed.length, raw: asset.length});
    res.writeHead(200, {...headers, 'Content-Type':'text/javascript', 'Content-Encoding':'gzip',
      'Vary':'Accept-Encoding', 'Content-Length': compressed.length});
    res.end(compressed);
  };
  send().catch(() => res.writeHead(500).end());
});

await new Promise((ok, reject) => server.once('error', reject).listen(0, '127.0.0.1', ok));
const origin = `http://127.0.0.1:${server.address().port}`;
let browser;
try {
  browser = process.env.ATO_TEST_CDP ? await chromium.connectOverCDP(process.env.ATO_TEST_CDP)
    : await chromium.launch({executablePath: process.env.ATO_CHROMIUM, chromiumSandbox: true});
  console.log('Chromium', browser.version());
  const context = await browser.newContext();
  const page = await context.newPage();
  const readCanary = await context.request.get(`${origin}/missing/wasm/assets/julia/${version}/canary.txt`);
  assert.equal(readCanary.status(), 200);
  assert.equal(await readCanary.text(), 'ATO Julia connect-src canary\n');
  const open = async mode => {
    await page.goto(`${origin}/${mode}/`);
    await page.evaluate(async () => { self.runLocal = (await import(`${location.pathname}api.mjs`)).runLocal; });
    assert.equal(await page.evaluate(() => crossOriginIsolated), false);
  };
  const run = (code, {input = [], args = [], options = [], wait = 0, timeout = 45} = {}) =>
    page.evaluate(async q => {
      const stdout = [], stderr = [], types = [];
      const start = performance.now();
      let markerMs, stoppedByTest = false;
      const [stop, first] = self.runLocal({language:'julia', code: new TextEncoder().encode(q.code),
        input: Uint8Array.from(q.input), options:q.options, programArguments:q.args, timeout:q.timeout});
      let next = first;
      for (;;) {
        const [message, rest] = await next;
        if (message.Done) return {stdout, stderr, types, done: message.Done, markerMs, stoppedByTest};
        const label = message.Stdout ? 'Stdout' : 'Stderr';
        types.push(label);
        for (const byte of message[label]) (label === 'Stdout' ? stdout : stderr).push(byte);
        if (q.wait && markerMs === undefined && new TextDecoder().decode(Uint8Array.from(stdout)).includes('infinite-loop-sentinel')) {
          markerMs = performance.now() - start;
          setTimeout(() => { stoppedByTest = true; stop(); }, q.wait);
        }
        next = rest;
      }
    }, {code, input, args, options, wait, timeout});
  const text = array => Buffer.from(array).toString('utf8');
  const check = (res, code, out, err) => {
    assert.equal(res.done.status_type, 'exited', text(res.stderr));
    assert.equal(res.done.status_value, code, text(res.stderr));
    assert.equal(res.done.timed_out, false);
    assert.deepEqual(res.stdout, typeof out === 'string' ? [...Buffer.from(out)] : out);
    assert.deepEqual(res.stderr, typeof err === 'string' ? [...Buffer.from(err)] : err);
    assert.equal(res.done.stdout_truncated, false);
    assert.equal(res.done.stderr_truncated, false);
  };
  const { hello_world: hello } = JSON.parse(await readFile(new URL('../../../languages.json', import.meta.url), 'utf8')).julia;
  for (const mode of modes.slice(1)) {
    await open(mode);
    const denied = await run(hello.code);
    assert.equal(denied.done.status_value, 1, mode);
    assert.match(text(denied.stderr), /requires enforced connect-src 'none'/, mode);
    assert.deepEqual(denied.stdout, []);
    assert.equal(requests.includes(`/${mode}/wasm/assets/julia/${version}/canary.txt`), mode !== 'allow-external', mode);
    assert.ok(!received.some(x => x.mode === mode), mode);
    console.log('ok fail-closed before payload:', mode);
  }
  await open('enforced');
  const fixture = await run(hello.code);
  check(fixture, 0, hello.output, '');
  const totals = received.filter(x => x.mode === 'enforced').reduce(({raw, bytes}, x) =>
    ({raw:raw+x.raw,bytes:bytes+x.bytes}), {raw:0,bytes:0});
  console.log('ok original ATO catalog fixture', {bootAndRunMs:fixture.done.elapsedMs,
    immutableModuleBytes:totals.raw, httpGzipModuleBytes:totals.bytes, workerBytes:worker.length});
  const io = await run(`
@assert VERSION == v"1.12.7" && Sys.WORD_SIZE == 64
@assert ARGS == ["", "-x", "雪", "\\$VAR\\n"]
@assert PROGRAM_FILE == (@__FILE__) == "/ATO/code"
@assert pwd() == "/ATO/context" && ENV["HOME"] == "/ATO/home"
@assert !isfile("/etc/passwd")
write(stdout, read(stdin)); write(stderr, UInt8[0xff, 0x00, 0xc3, 0xa9]); exit(7)
`, {args: ['', '-x', '雪', '$VAR\n'], input: [0, 255, 10]});
  check(io, 7, [0, 255, 10], [255, 0, 195, 169]);
  console.log('ok ATO byte-stream/raw CLI, separate stderr and explicit exit');
  const code = `using LinearAlgebra
f(n::Int) = sum(i^2 for i in 1:n)
print(f(11), ":", factorial(big(20)), ":", dot([1, 2], [3, 4]))`;
  check(await run(code), 0, '506:2432902008176640000:11', '');
  console.log('ok fresh typed source and stdlib');
  for (const [code, diagnostic] of [['begin\n  =\nend', /ParseError/], ['error("ATO probe runtime sentinel")', /ATO probe runtime sentinel/]]) {
    const res = await run(code);
    assert.equal(res.done.status_value, 1, text(res.stderr));
    assert.match(text(res.stderr), diagnostic);
    assert.match(text(res.stderr), /\/ATO\/code/);
    assert.deepEqual(res.stdout, []);
  }
  console.log('ok ATO syntax and runtime diagnostics');
  const capped = await run('write(stdout, fill(0x41, 140000)); write(stderr, fill(0x42, 140000)); nothing');
  assert.equal(capped.done.status_value, 0, text(capped.stderr));
  assert.equal(capped.done.stdout_truncated, true);
  assert.equal(capped.done.stderr_truncated, true);
  assert.equal(capped.stdout.length, 128 * 1024);
  assert.equal(capped.stderr.length, 128 * 1024);
  assert.ok(capped.stdout.every(b => b === 65) && capped.stderr.every(b => b === 66));
  console.log('ok independent ATO stream caps');
  const stopped = await run('println("infinite-loop-sentinel"); flush(stdout); while true end', {wait: 250});
  assert.equal(stopped.done.status_type, 'stopped');
  assert.equal(stopped.done.timed_out, false);
  assert.equal(stopped.stoppedByTest, true);
  assert.equal(text(stopped.stdout), 'infinite-loop-sentinel\n');
  check(await run(hello.code), 0, hello.output, '');
  console.log('ok ATO cancellation after live byte-stream marker, then fresh recovery', {bootToMarkerMs:stopped.markerMs});
  assert.ok(!requests.some(r => r.startsWith('/enforced/') && r.endsWith('/canary.txt')));
  assert.ok(requests.every(path => /^\/(enforced|missing|report|enforced-page-only|allow-self|allow-external)\/(api\.mjs|wasm\/julia\.js|wasm\/assets\/|$)/.test(path)), requests.join('\n'));
  console.log('ok no canary reached under enforced CSP; static assets only');
  await context.close();
} finally {
  try { await browser?.close(); } finally { server.close(); }
}
