// Private static-only receipt. See MODERN.md for input provenance.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { chromium } from '../../node_modules/playwright-core/index.mjs';
import { probeLoader } from './modern-host.mjs';

const dir = process.argv[2];
assert.ok(dir, 'Usage: node frontend/wasm/julia/modern-probe.mjs /path/to/locked-notebook');
const locked = {
  "kernel.snapshot.wasm.parts.json": "7e0247d52d7d384c9fefe629d0d81d2271a087055aae70bce3bb94499a07fda2",
  "kernel.snapshot.memory.parts.json": "3ced6e7c3b14c620f15970f2c42220e374466ac0d411e446d4b77e749d52ebb8",
  "kernel.snapshot.tar.parts.json": "2e92dcc61a0a6c2346945249d229e81d5e830b25fe55f0e55addb2cabede7ea0",
  "kernel.snapshot.made.json": "7cc2b7fc7e4bd227a78fd021d7906339a0fb1e30dc83f4ae749c6d3d06125037"
};
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
async function verify(name, digest) {
  const data = await readFile(join(dir, name));
  assert.equal(sha(data), digest, name);
  return data;
}
const manifests = {};
const routes = new Map();
const madeName = 'kernel.snapshot.made.json';
for (const [name, digest] of Object.entries(locked)) {
  const data = await verify(name, digest);
  manifests[name] = JSON.parse(data);
  if (name === madeName) continue;
  for (const part of manifests[name].parts) {
    const data = await verify(part.name, part.hash);
    assert.equal(data.length, part.size);
    routes.set(`/${part.name}`, ['application/octet-stream', join(dir, part.name)]);
  }
}
const policy = "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'none'; connect-src 'none'";
const worker = await readFile(new URL('./modern-worker.mjs', import.meta.url));
const loader = probeLoader(await readFile(join(dir, 'whisk.mjs'), 'utf8'));
const reqs = [];
const server = createServer((req, res) => {
  reqs.push(req.url);
  const headers = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };
  const bytes = (type, body, csp = policy) => res.writeHead(200, {...headers,
    'Content-Type': type, 'Content-Security-Policy': csp}).end(body);
  if (req.method !== 'GET') return res.writeHead(405).end();
  if (req.url === '/') return bytes('text/html', '<!doctype html><title>Whisk modern Julia probe</title>',
    "default-src 'none'; connect-src 'self'; worker-src 'self'");
  if (req.url === '/modern-worker.mjs') return bytes('text/javascript', worker);
  if (req.url === '/modern-locked-loader.mjs') return bytes('text/javascript', loader);
  const part = routes.get(req.url);
  if (!part) return res.writeHead(404).end();
  res.writeHead(200, {...headers, 'Content-Type': part[0]});
  createReadStream(part[1]).pipe(res);
});
await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
let browser;
try {
  browser = process.env.ATO_TEST_CDP ? await chromium.connectOverCDP(process.env.ATO_TEST_CDP)
    : await chromium.launch({executablePath: process.env.ATO_CHROMIUM, chromiumSandbox: true});
  console.log('Chromium', browser.version());
  const context = await browser.newContext();
  const origin = `http://127.0.0.1:${server.address().port}`;
  await context.route('**/*', route => route.request().url().startsWith(`${origin}/`) ? route.continue() : route.abort());
  const page = await context.newPage();
  page.on('pageerror', e => console.error(e));
  page.on('console', msg => console.log('browser', msg.text()));
  await page.goto(`${origin}/`);
  const parts = kind => manifests[`kernel.snapshot.${kind}.parts.json`].parts;
  const bootStart = performance.now();
  await page.evaluate(async ({sets, made}) => {
    // The test page alone fetches static bytes. The guest Worker cannot even fetch its
    // own origin; source is never appended to URLs or passed through to this server.
    const assets = {};
    await Promise.all(Object.entries(sets).map(async ([kind, set]) => {
      assets[kind] = await Promise.all(set.map(async ({name, size}) => {
        const res = await fetch('/' + name);
        if (!res.ok) throw Error(`failed to load ${name}: ${res.status}`);
        const data = await res.arrayBuffer();
        if (data.byteLength !== size) throw Error(`wrong size for ${name}`);
        return data;
      }));
    }));
    self.runJulia = ({code, input, args, wait}) => new Promise((resolve, reject) => {
      const worker = new Worker('/modern-worker.mjs', {type: 'module'});
      let initial, cancel, progress;
      const deadline = setTimeout(() => { finish(); reject(Error('Julia Worker deadline exceeded')); }, 90000);
      const start = performance.now();
      function finish() { clearTimeout(deadline); clearTimeout(cancel); worker.terminate(); }
      worker.onerror = e => { finish(); reject(Error(e.message)); };
      worker.onmessage = ({ data }) => {
        if (data.type === 'ready') {
          initial = data;
          const bytes = new TextEncoder().encode(code);
          worker.postMessage({type: 'run', code: bytes, input: Uint8Array.from(input), args, expectMarker: Boolean(wait)});
        } else if (data.type === 'running') {
          progress = data;
          if (wait) cancel = setTimeout(() => { finish(); resolve({cancelled: true, elapsed: performance.now() - start, progress, initial}); }, wait);
        } else if (data.type === 'error') {
          finish(); reject(Error(data.message));
        } else {
          finish();
          resolve({...data, stdout: Array.from(data.stdout), stderr: Array.from(data.stderr), initial, elapsed: performance.now() - start});
        }
      };
      worker.postMessage({type: 'boot', ...assets, made});
    });
  }, {sets: {wasm: parts('wasm'), files: parts('tar'), memory: parts('memory')}, made: manifests[madeName]});
  console.log('preloaded locked static assets, ms', Math.round(performance.now() - bootStart));
  const run = (code, options = {}) => page.evaluate(q => self.runJulia(q), {code, input: [], args: [], ...options});
  const { hello_world: hello } = JSON.parse(await readFile(new URL('../../../languages.json', import.meta.url), 'utf8')).julia;
  const fixture = await run(hello.code);
  const text = array => Buffer.from(array).toString('utf8');
  const check = (result, code, stdout, stderr) => {
    assert.equal(result.status, code, text(result.stderr));
    assert.deepEqual(result.stdout, typeof stdout === 'string' ? [...Buffer.from(stdout)] : stdout);
    assert.deepEqual(result.stderr, typeof stderr === 'string' ? [...Buffer.from(stderr)] : stderr);
    assert.deepEqual(result.truncated, [false, false]);
    assert.equal(result.initial.loopbackDenied, true);
  };
  check(fixture, 0, hello.output, '');
  console.log('ok original Julia fixture', {ms: Math.round(fixture.elapsed), compiledModules: fixture.compiledModules});
  console.log('guest import inventory', JSON.stringify(fixture.initial.imports));
  const compiled = await run(`
@assert VERSION == v"1.12.7" && Sys.WORD_SIZE == 64
@assert Base.GIT_VERSION_INFO.commit == "6d172b025e4befc4d274d9fbc9339917a8a86b65"
ccall(:whisk_compile_after, Cvoid, (UInt64,), 0)
function ato_collatz_score_v1(n::Int)
    k = 0
    while n > 1
        n = iseven(n) ? n ÷ 2 : 3n + 1
        k += 1
    end
    return k
end
print(sum(ato_collatz_score_v1(n) for n in 1:20))
`);
  check(compiled, 0, '196', '');
  assert.ok(compiled.compiledModules > 0);
  console.log('ok fresh typed Julia source + wasm compilation', {ms: Math.round(compiled.elapsed), compiledModules: compiled.compiledModules});
  const io = await run(`
@assert ARGS == ["", "-x", "雪", "\\$VAR\\n"]
@assert PROGRAM_FILE == (@__FILE__) == "/ATO/code"
@assert pwd() == "/ATO/context" && ENV["HOME"] == "/ATO/home"
@assert !isfile("/etc/passwd")
write(stdout, read(stdin)); write(stderr, UInt8[0xff, 0x00, 0xc3, 0xa9]); exit(7)
`, {args: ['', '-x', '雪', '$VAR\n'], input: [0, 255, 10]});
  check(io, 7, [0, 255, 10], [255, 0, 195, 169]);
  console.log('ok binary I/O, argv, VFS context and exit(7)');
  for (const [code, diagnostic] of [['begin\n  =\nend', /ParseError/], ['error("ATO probe runtime sentinel")', /ATO probe runtime sentinel/]]) {
    const res = await run(code);
    assert.equal(res.status, 1, text(res.stderr));
    assert.match(text(res.stderr), diagnostic);
    assert.match(text(res.stderr), /\/ATO\/code/);
    assert.deepEqual(res.stdout, []);
  }
  console.log('ok syntax and runtime diagnostics');
  const capped = await run('write(stdout, fill(0x41, 140000)); write(stderr, fill(0x42, 140000)); nothing');
  assert.equal(capped.status, 0, text(capped.stderr));
  assert.deepEqual(capped.truncated, [true, true]);
  assert.equal(capped.stdout.length, 128 * 1024);
  assert.equal(capped.stderr.length, 128 * 1024);
  assert.ok(capped.stdout.every(b => b === 65) && capped.stderr.every(b => b === 66));
  console.log('ok independent 128 KiB stream ceilings');
  const stopped = await run('println("infinite-loop-sentinel"); flush(stdout); while true end', {wait: 500});
  assert.equal(stopped.cancelled, true);
  assert.equal(stopped.progress.marker, true);
  check(await run(hello.code), 0, hello.output, '');
  assert.ok(reqs.every(url => routes.has(url) || ['/','/modern-worker.mjs','/modern-locked-loader.mjs','/favicon.ico'].includes(url)), reqs.join('\n'));
  console.log('ok cancellation after guest marker; fresh Worker recovers; static requests only', {ms: Math.round(stopped.elapsed)});
  await context.close();
} finally {
  try { await browser?.close(); } finally { server.close(); }
}
