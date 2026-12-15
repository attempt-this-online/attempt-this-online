import assert from 'node:assert/strict';
import { deflateRawSync } from 'node:zlib';
import { encode } from '@msgpack/msgpack';
import { chromium } from 'playwright-core';
// Against a private Scala.js export, with a freshly launched sandboxed Chrome via CDP.
const base = new URL(process.env.ATO_TEST_URL);
assert.equal(base.hostname, '127.0.0.1');
assert.ok(base.pathname.endsWith('/'), 'expected the base URL with a trailing slash');
const browser = await chromium.connectOverCDP(process.env.ATO_TEST_CDP);
const context = await browser.newContext();
const denied = [];
await context.route('**/*', route => {
  const url = new URL(route.request().url());
  if (url.origin !== base.origin || url.pathname.includes('/api/')) {
    denied.push(url.href);
    return route.abort();
  }
  return route.continue();
});
const page = await context.newPage();
try {
  const code = '@main\ndef main = print("Hello, World!")';
  const fields = ['scala3','','','utf-8',code,'utf-8','','utf-8','[]','','utf-8'];
  const link = new URL('run/?1=' + deflateRawSync(encode(fields)).toString('base64url'), base);
  await page.goto(link.href);
  await page.getByText('Browser target: Scala.js.', {exact: false}).waitFor();
  const go = page.getByRole('button', {name:'Execute',exact:true});
  await go.click();
  await page.getByText('Exited with status code 0', {exact:true}).waitFor({timeout: 65000});
  assert.equal(await page.locator('#stdout').inputValue(), 'Hello, World!');
  assert.equal(await page.locator('#stderr').inputValue(), '');
  assert.deepEqual(denied, []);
  const cdp = await context.newCDPSession(page);
  const created = new Map(), destroyed = new Set();
  cdp.on('Target.attachedToTarget', ({sessionId, targetInfo}) => {
    created.set(sessionId, targetInfo);
  });
  cdp.on('Target.detachedFromTarget', ({sessionId}) => destroyed.add(sessionId));
  await cdp.send('Target.setAutoAttach', {autoAttach:true, waitForDebuggerOnStart:false, flatten:true});
  const finite = `import scala.scalajs.js
@main def finite(): Unit =
  js.Dynamic.global.console.info("ATO finite execution started")
  val until = js.Date.now() + 12000
  var total = 0
  while js.Date.now() < until do total += 1
  print(total)`;
  await page.locator('#code').fill(finite);
  const witness = page.waitForEvent('console', {predicate: m => m.text() === 'ATO finite execution started', timeout: 62000});
  await go.click();
  await witness;
  const workerURL = new URL('wasm/scala3-js.js',base).href;
  const targets = [...created].filter(([id,t]) => t.type === 'worker' && t.url === workerURL && !destroyed.has(id)).map(([id]) => id);
  assert.equal(targets.length, 1, JSON.stringify([...created.values()]));
  await page.getByRole('button', { name: 'Stop', exact: true }).click();
  await page.getByText('Stopped', {exact:true}).waitFor();
  const until = performance.now() + 2000;
  while (!destroyed.has(targets[0]) && performance.now() < until)
    await new Promise(resolve => setTimeout(resolve, 25));
  assert.ok(destroyed.has(targets[0]), 'page CDP reports exact Worker session detached');
  assert.ok(!page.workers().some(worker => worker.url() === workerURL), 'no Worker still tracked by page');
  assert.equal(await page.locator('#stdout').inputValue(), '');
  await page.locator('#code').fill(code);
  await go.click();
  await page.getByText('Exited with status code 0', {exact:true}).waitFor({timeout:65000});
  assert.equal(await page.locator('#stdout').inputValue(), 'Hello, World!');
  assert.deepEqual(denied, []);
  console.log('ok editor Scala 3 active finite Stop, dedicated Worker detach, same-page recovery');
  console.log('ok editor Scala 3 existing permalink, backend disclosure, exact stdout and exit');
} finally { await context.close(); await browser.close(); }
