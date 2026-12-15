// Smoke against a static tree with math assets staged under wasm/assets/math/.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright-core';

const catalog = JSON.parse(await readFile(new URL('../../../languages.json', import.meta.url), 'utf8'));
const base = new URL(process.env.ATO_TEST_URL || 'http://127.0.0.1:8000/');
if (!base.pathname.endsWith('/')) base.pathname += '/';
const workers = { dirac: 'math-cli', k_ngn: 'math-ngn', pari_gp: 'math-gp' };
const external = process.env.ATO_TEST_CDP;
const browser = external ? await chromium.connectOverCDP(external)
  : await chromium.launch({ executablePath: process.env.ATO_CHROMIUM, chromiumSandbox: true });
try {
  const context = await browser.newContext({ serviceWorkers: 'block' });
  const unexpected = [];
  await context.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin === base.origin && !url.pathname.includes('/api/')) return route.continue();
    unexpected.push(url.href);
    return route.abort();
  });
  const page = await context.newPage();
  await page.goto(base.href);
  async function run(language, code, input = '', programArguments = [], options = []) {
    return page.evaluate(({ url, language, code, input, programArguments, options }) => new Promise((resolve, reject) => {
      const worker = new Worker(url), decoder = new TextDecoder(), encoder = new TextEncoder();
      const buffers = { stdout: [], stderr: [] };
      function finish(result, callback) {
        worker.terminate();
        clearTimeout(timer);
        callback(result);
      }
      const timer = setTimeout(() => finish(Error(`Worker timeout: ${language}`), reject), 15_000);
      const join = chunks => {
        const bytes = new Uint8Array(chunks.reduce((size, chunk) => size + chunk.length, 0));
        let offset = 0;
        for (const chunk of chunks) {
          bytes.set(chunk, offset);
          offset += chunk.length;
        }
        return decoder.decode(bytes);
      };
      worker.onmessage = ({ data }) => {
        if (Object.hasOwn(buffers, data.type)) buffers[data.type].push(data.bytes);
        else finish({ ...data, stdout: join(buffers.stdout), stderr: join(buffers.stderr) }, resolve);
      };
      worker.onerror = error => finish(Error(error.message), reject);
      worker.postMessage({ language, code: encoder.encode(code), input: encoder.encode(input), options, programArguments, timeout: 15 });
    }), { url: new URL(`wasm/${workers[language]}.js`, base).href, language, code, input, programArguments, options });
  }
  const done = (stdout, code = 0, stderr = '', truncated = [false, false]) => ({ type: 'done', stdout, stderr, code, truncated });
  for (const language of Object.keys(workers)) {
    const { code, output } = catalog[language].hello_world;
    assert.deepEqual(await run(language, code), done(output), language);
    console.log(`passed ${language} catalog fixture`);
  }
  assert.deepEqual(await run('k_ngn', '`0:0:0', 'line\n'), done('line\n'));
  assert.deepEqual(await run('k_ngn', '`0:x 0', '', ['from argv']), done('from argv\n'));
  assert.deepEqual(await run('k_ngn', '`0:140000#"ab"'), done('ab'.repeat(65536), 0, '', [true, false]));
  assert.deepEqual(await run('k_ngn', '`2:"error"'), done('', 1, "'type\n `2:\"error\"\n  ^\n"));
  assert.deepEqual(await run('pari_gp', 'print1(input()+2^80)', '123\n'), done('1208925819614629174706299'));
  assert.deepEqual(await run('pari_gp', 'quit(7)'), done('', 7));
  assert.deepEqual(await run('pari_gp', 'for(i=1,140,print1(Strchr(vector(1024,j,65))))'), done('A'.repeat(131072), 0, '', [true, false]));
  const error = await run('pari_gp', 'error("fixture")');
  assert.equal(error.type, 'done');
  assert.equal(error.stdout, '');
  assert.match(error.stderr, /user error: fixture/);
  assert.deepEqual(unexpected, []);
  console.log('passed ngn/k and PARI/GP additional I/O, status, and limit tests');
  await context.close();
} finally {
  await browser.close();
}
