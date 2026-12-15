// Run the exact retained bootstrap Worker in a fresh, externally sandboxed Chromium.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { access, lstat, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const [httpPort, cdpPort, outputArg] = process.argv.slice(2);
for (const port of [httpPort, cdpPort]) {
  assert(/^\d{1,5}$/.test(port ?? '') && Number(port) > 0 && Number(port) <= 65535,
    'Usage: node build.mjs HTTP_PORT CDP_PORT NEW_OUTPUT_DIR');
}
assert(outputArg, 'a new output directory is required');
const out = resolve(outputArg);
const root = fileURLToPath(new URL('../../../../', import.meta.url));
const fromRoot = relative(root, out);
assert(fromRoot.startsWith('..' + '/') || fromRoot === '..', 'use scratch outside the checkout');
await access(dirname(out));
await assert.rejects(lstat(out), {code: 'ENOENT'}, 'output must not already exist');
const base = `http://127.0.0.1:${httpPort}`;
const lock = JSON.parse(await readFile(new URL('../assets.lock.json', import.meta.url)));
const {maven: deps, linker_ir_manifest_sha256: packManifestSha} = lock.bridge_build_inputs;
let browser, context, watchdog, staging;
const blocked = [];
try {
  browser = await chromium.connectOverCDP(`http://127.0.0.1:${cdpPort}`, {timeout: 10000});
  context = await browser.newContext({serviceWorkers: 'block'});
  await context.route('**/*', route => {
    const request = route.request();
    const url = new URL(request.url());
    if ((url.origin === base && !url.search && request.method() === 'GET') || url.protocol === 'data:') {
      return route.continue();
    }
    if (blocked.length < 32) blocked.push({origin: url.origin, method: request.method()});
    return route.abort();
  });
  const page = await context.newPage();
  await page.goto(base, {timeout: 10000});
  const session = await browser.newBrowserCDPSession();
  const {processInfo} = await session.send('SystemInfo.getProcessInfo');
  const renderer = [];
  for (const {id, type} of processInfo) {
    if (type !== 'renderer') continue;
    try {
      const status = await readFile(`/proc/${id}/status`, 'utf8');
      const uid = status.match(/^Uid:\s+(\d+)\s+(\d+)\s+(\d+)\s+(\d+)$/m)?.slice(1);
      const args = (await readFile(`/proc/${id}/cmdline`, 'utf8')).split('\0');
      assert(uid && uid[0] !== '0' && uid.every(value => value === uid[0]) &&
        /^Seccomp:\s+2$/m.test(status) && /^NoNewPrivs:\s+1$/m.test(status) &&
        !args.includes('--no-sandbox'), 'Chromium renderer is not sandboxed and non-root');
      renderer.push({pid: id, uid: uid[0], seccomp: 2, noNewPrivs: 1});
    } catch (error) {
      if (!['ENOENT', 'ESRCH'].includes(error.code)) throw error;
    }
  }
  assert(renderer.length, 'no verified Chromium renderer');
  assert(await page.evaluate(() => typeof WebAssembly.JSTag !== 'undefined' &&
    typeof WebAssembly.Suspending === 'function' && typeof WebAssembly.promising === 'function'));
  const result = await Promise.race([
    page.evaluate(input => new Promise(resolve => {
      const worker = new Worker('/build-worker.js', {type: 'module'});
      const pending = [];
      const start = performance.now();
      const end = message => {
        clearTimeout(timer);
        worker.terminate();
        resolve({...message, ms: performance.now() - start, pending});
      };
      const timer = setTimeout(() => end({type: 'worker-timeout'}), 420000);
      worker.onmessage = ({data}) => {
        if (data.type !== 'progress') return end(data);
        if (pending.length >= 100) return end({type: 'progress-overflow'});
        pending.push({phase: data.phase, ms: performance.now() - start});
      };
      worker.onerror = event => end({type: 'worker-error', message: event.message});
      worker.postMessage(input);
    }), {deps, packManifestSha, memberCount: 1971}),
    new Promise((_, reject) => {
      watchdog = setTimeout(() => reject(new Error('422-second host rebuild deadline')), 422000);
    }),
  ]);
  if (result.type !== 'built') throw new Error(JSON.stringify(result));
  assert.deepEqual(blocked, []);
  const {code, helper, ...receipt} = result;
  const files = {'bridge.mjs': code, 'helper-ir.json': JSON.stringify(helper)};
  const hashes = {};
  for (const [name, content] of Object.entries(files)) {
    assert(typeof content === 'string' && Buffer.byteLength(content) <= 32 * 1024 * 1024,
      `missing or excessively large build output: ${name}`);
    hashes[name] = createHash('sha256').update(content).digest('hex');
  }
  const mismatches = Object.keys(files).filter(name => hashes[name] !== lock.bridge_assets[name]);
  const target = mismatches.length ? out + '.mismatch' : out;
  await assert.rejects(lstat(target), {code: 'ENOENT'}, 'output or mismatch path already exists');
  staging = await mkdtemp(join(dirname(out), '.scala-output-'));
  for (const [name, content] of Object.entries(files)) await writeFile(join(staging, name), content, {flag: 'wx'});
  await writeFile(join(staging, 'build-receipt.json'), JSON.stringify({receipt, renderer, hashes,
    expected: lock.bridge_assets, mismatches}, null, 2) + '\n');
  await rename(staging, target);
  staging = undefined;
  if (mismatches.length) throw new Error(`rebuild mismatch for ${mismatches.join(', ')}; retained privately at ${target}; do not update the lock`);
  console.log('Rebuilt and verified both Scala.js bridge assets');
} finally {
  clearTimeout(watchdog);
  if (staging) await rm(staging, {recursive: true, force: true});
  await context?.close();
  await browser?.close();
}
