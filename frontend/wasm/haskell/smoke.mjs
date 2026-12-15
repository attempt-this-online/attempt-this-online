// Start a static server with the worker and staged assets in wasm/.
// ATO_TEST_CDP points at an already running sandboxed Chromium instance.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright-core';

const base = new URL(process.env.ATO_TEST_URL || 'http://127.0.0.1:8000/');
if (!base.pathname.endsWith('/')) base.pathname += '/';
const catalog = JSON.parse(await readFile(new URL('../../../languages.json', import.meta.url), 'utf8'));
const browser = process.env.ATO_TEST_CDP
  ? await chromium.connectOverCDP(process.env.ATO_TEST_CDP)
  : await chromium.launch({ executablePath: process.env.ATO_CHROMIUM, chromiumSandbox: true });
try {
  const context = await browser.newContext();
  const outside = [];
  await context.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== base.origin || url.pathname.includes('/api/')) {
      outside.push(url.href);
      return route.abort();
    }
    return route.continue();
  });
  const page = await context.newPage();
  await page.goto(base.href);
  function run(language, code, input = '', options = [], programArguments = [], timeout = 25_000) {
    return page.evaluate(({ url, language, code, input, options, programArguments, timeout }) => new Promise(resolve => {
      const worker = new Worker(url);
      const streams = [[], []];
      const finish = result => {
        worker.terminate();
        clearTimeout(timer);
        const decode = bytes => new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(bytes));
        resolve({ ...result, stdout: decode(streams[0]), stderr: decode(streams[1]) });
      };
      const timer = setTimeout(() => finish({ type: 'timeout' }), timeout);
      worker.onerror = event => finish({ type: 'error', message: event.message });
      worker.onmessage = ({ data }) => {
        if (data.type === 'stdout' || data.type === 'stderr') {
          streams[data.type === 'stderr' ? 1 : 0].push(...data.bytes);
        } else finish(data);
      };
      const enc = new TextEncoder();
      worker.postMessage({language, code: enc.encode(code), input: enc.encode(input), options, programArguments, timeout});
    }), { url: new URL('wasm/haskell-cli.js', base).href, language, code, input, options, programArguments, timeout });
  }
  function check(result, stdout, stderr = '') {
    assert.deepEqual(result, { type: 'done', code: 0, truncated: [false, false], stdout, stderr });
  }
  for (const language of ['whitespace', 'nekomata', 'hops']) {
    const { code, output } = catalog[language].hello_world;
    check(await run(language, code), output);
  }
  check(await run('nekomata', 'ʷ{←Pᶜ←', '7', ['-n']), '21\n');
  check(await run('nekomata', '↕=', '"boat" "toab"', [], ['-e']), 'True\n');
  const badNeko = await run('nekomata', '💥');
  assert.equal(badNeko.code, 1);
  assert.match(badNeko.stderr, /not in Nekomata's code page/);
  check(await run('hops', catalog.hops.hello_world.code, '', ['--prec', '4']),
    '{"hops":"f=1+(x+x^2)*f","seq":[1,1,2,3]}\n');
  check(await run('hops', 'A000001', '', ['--prec', '6']), '{"hops":"A000001","seq":[0,1,1,1,2,1]}\n');
  check(await run('hops', '', '1, 2, 3\n5, 6, 7', ['--tag', '10']),
    '{"hops":"TAG000010","seq":[1,2,3]}\n{"hops":"TAG000011","seq":[5,6,7]}\n');
  const push = n => '   ' + n.toString(2).replaceAll('0', ' ').replaceAll('1', '\t') + '\n';
  const output = '\t\n  ', end = '\n\n\n';
  const label = n => '\n  ' + n + '\n', jump = n => '\n \n' + n + '\n', ifzero = n => '\n\t ' + n + '\n';
  const echo = push(0) + '\t\n\t ' + push(0) + '\t\t\t' + output + end;
  check(await run('whitespace', echo, 'é', ['--help'], ['ignored']), 'é');
  const invalid = await run('whitespace', '\t\t');
  assert.equal(invalid.type, 'done');
  assert.equal(invalid.code, 1);
  assert.match(invalid.stderr, /Unrecognised input/);
  const count = 128 * 1024;
  const overflow = push(count + 1) + label('\t') + push(65) + output + push(1) + '\t  \t \n ' +
    ifzero(' ') + jump('\t') + label(' ') + end;
  assert.deepEqual(await run('whitespace', overflow), {
    type: 'done', code: 0, truncated: [true, false], stdout: 'A'.repeat(count), stderr: '',
  });
  assert.equal((await run('whitespace', label('\t') + jump('\t'), '', [], [], 500)).type, 'timeout');
  check(await run('whitespace', echo, 'é'), 'é');
  assert.deepEqual(outside, []);
  await context.close();
  console.log('Haskell-built interpreters: browser smoke passed');
} finally {
  await browser.close();
}
