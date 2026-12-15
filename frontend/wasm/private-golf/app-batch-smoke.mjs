// This harness serves only an explicitly supplied private K batch stage.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import ts from 'typescript';
import { testKBatch } from './k-batch-cases.mjs';

const [stage, cdp, layout = 'standalone'] = process.argv.slice(2);
assert.ok(stage && cdp && ['standalone', 'product'].includes(layout),
  'usage: node app-batch-smoke.mjs PRIVATE_STAGE SANDBOXED_CHROMIUM_CDP [standalone|product]');
const worker = layout === 'product' ? 'ktye' : 'k_ktye_batch';
const base = '/ato';
const source = await readFile(new URL('../../lib/api.ts', import.meta.url), 'utf8');
const registryImport = "import registry from './wasm-runtimes.generated.json';";
const baseExpression = "process.env.NEXT_PUBLIC_BASE_PATH || ''";
assert.equal(source.split(registryImport).length, 2);
assert.equal(source.split(baseExpression).length, 2);
const api = ts.transpileModule(source.replace(registryImport,
  `const registry = { k_ktye: { worker: ${JSON.stringify(worker)}, options: true } };`)
  .replace(baseExpression, JSON.stringify(base)), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022 },
}).outputText;
const ktyeLegacy = JSON.parse(await readFile(new URL('./ktye-legacy-fixture.json', import.meta.url), 'utf8'));
const assets = new Map([
  [`${base}/`, ['text/html', '<!doctype html><title>Private ATO K adapter test</title>']],
  [`${base}/api.mjs`, ['text/javascript', api]],
]);
const names = layout === 'product'
  ? ['ktye.js', 'webvm-cli.js', ...['k_ktye_batch.js', 'k.js', 'k.wasm'].map(name => `assets/ktye/${name}`)]
  : ['k_ktye_batch.js', 'webvm-cli.js', 'k.js', 'k.wasm'];
for (const name of names) {
  assets.set(`${base}/wasm/${name}`, [name.endsWith('.wasm') ? 'application/wasm' : 'text/javascript',
    await readFile(join(stage, name))]);
}
const received = [];
const server = createServer((request, response) => {
  received.push(request.url);
  const entry = assets.get(request.url);
  if (request.method !== 'GET' || !entry) return response.writeHead(404).end();
  const [type, body] = entry;
  response.writeHead(200, { 'Content-Type': type, 'X-Content-Type-Options': 'nosniff' }).end(body);
});
await new Promise((ok, reject) => server.once('error', reject).listen(0, '127.0.0.1', ok));
const origin = `http://127.0.0.1:${server.address().port}`;
let browser;
try {
  browser = await chromium.connectOverCDP(cdp);
  const context = await browser.newContext({serviceWorkers: 'block'});
  const escaped = [];
  await context.route('**/*', request => {
    const url = new URL(request.request().url());
    if (url.origin === origin && assets.has(url.pathname)) return request.continue();
    escaped.push(url.href);
    return request.abort();
  });
  const page = await context.newPage();
  await page.goto(`${origin}${base}/`);
  const run = (code, {input = [], options = [], args = [], stopAfterStdout = false} = {}) => page.evaluate(
    async ({code, input, options, args, stopAfterStdout}) => {
      const {runLocal} = await import('./api.mjs');
      const [stop, first] = runLocal({ language: 'k_ktye', code: new TextEncoder().encode(code),
        input: Uint8Array.from(input), options, programArguments: args, timeout: 10 });
      let pending = first;
      const stdout = [], stderr = [];
      while (pending) {
        const [message, next] = await pending;
        pending = next;
        if ('Stdout' in message) {
          stdout.push(...message.Stdout);
          if (stopAfterStdout) stop();
        } else if ('Stderr' in message) stderr.push(...message.Stderr);
        else if ('Done' in message) {
          const d = message.Done;
          if (d.timed_out) throw Error('ATO run timed out');
          if (d.status_type === 'stopped') return { stopped: true, stdout };
          return { stdout, stderr, code: d.status_value, truncated: [d.stdout_truncated, d.stderr_truncated] };
        }
      }
      throw Error('ATO did not send a terminal status');
    }, {code, input, options, args, stopAfterStdout});
  await testKBatch(run, ktyeLegacy);
  assert.deepEqual(escaped, []);
  assert.ok(received.includes(`${base}/wasm/${layout === 'product' ? 'assets/ktye/' : ''}k.wasm`));
  console.log('ok ATO runLocal: nonempty base path and private K batch profile');
  await context.close();
} finally {
  if (browser) await browser.close();
  server.closeAllConnections();
  await new Promise(ok => server.close(ok));
}
