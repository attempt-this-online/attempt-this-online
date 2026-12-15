// Run from the checkout with ATO_JVMMORE_URL and ATO_JVMMORE_CDP set (no host runner).
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from '../../node_modules/playwright-core/index.mjs';

const catalog = JSON.parse(await readFile(new URL('../../../languages.json', import.meta.url)));
const base = process.env.ATO_JVMMORE_URL;
const browser = await chromium.connectOverCDP(process.env.ATO_JVMMORE_CDP);
const page = await browser.contexts()[0].newPage();
const decoder = new TextDecoder();

function checkStatus(result, code) {
  assert.equal(result.type, 'done', JSON.stringify(result));
  assert.equal(result.code, code, decoder.decode(Uint8Array.from(result.stderr)));
}

async function run(language, code, { input = [], options = [], args = [], timeout = 45000 } = {}) {
  return page.evaluate(({ language, code, input, options, args, timeout }) => new Promise(resolve => {
    const worker = new Worker('/wasm/jvmmore.js');
    const streams = { stdout: [], stderr: [] };
    function finish(result) {
      clearTimeout(timer);
      worker.terminate();
      resolve({ ...result, ...streams });
    }
    const timer = setTimeout(() => finish({ type: 'timeout' }), timeout);
    worker.onmessage = ({ data }) => {
      if (data.bytes) streams[data.type].push(...data.bytes);
      else finish(data);
    };
    worker.onerror = error => finish({ type: 'error', message: error.message });
    worker.postMessage({ language, code: new TextEncoder().encode(code), input: Uint8Array.from(input),
      options, programArguments: args, timeout: timeout / 1000 });
  }), { language, code, input, options, args, timeout });
}

try {
  await page.goto(base);
  assert.equal(await page.evaluate(() => crossOriginIsolated), true);

  const { code, output } = catalog.kamilalisp.hello_world;
  const world = await run('kamilalisp', code);
  checkStatus(world, 0);
  assert.equal(decoder.decode(Uint8Array.from(world.stdout)), output);
  console.log('kamilalisp: original catalog fixture');

  const io = await run('kamilalisp', `(io:writeln args)
(io:writeln sh:cwd)
(io:writeln (io:get-file-buffer "/ATO/input"))
(io:writeln (+ 1.25 0.75))`, { input: [0, 10, 128, 255], args: ['hi there', '', 'café'] });
  checkStatus(io, 0);
  assert.equal(decoder.decode(Uint8Array.from(io.stdout)), '["hi there"\n ""\n "café"]\n/ATO/context\n(0 10 -128 -1)\n2\n');
  console.log('kamilalisp: argv, cwd, binary input file and decimal arithmetic');

  const capped = await run('kamilalisp', '(io:writeln (io:get-file "/ATO/input"))', { input: Array(131080).fill(65) });
  checkStatus(capped, 0);
  assert.deepEqual(capped.truncated, [true, false]);
  assert.equal(capped.stdout.length, 131072);
  assert.ok(capped.stdout.every(b => b === 65));
  console.log('kamilalisp: exact 128 KiB stdout cap');

  const options = await run('kamilalisp', code, { options: ['--remote'] });
  assert.equal(options.type, 'error');
  assert.match(options.message, /script files only/);
  const nul = await run('kamilalisp', code, { args: ['nul\0arg'] });
  assert.equal(nul.type, 'error');
  assert.match(nul.message, /contain NUL/);
  console.log('kamilalisp: unsupported mode and NUL argument rejected');

  await page.goto(new URL('/unisolated.html', base).href);
  assert.equal(await page.evaluate(() => crossOriginIsolated), false);
  const blocked = await run('kamilalisp', code);
  assert.equal(blocked.type, 'error');
  assert.match(blocked.message, /isolation/);
  console.log('kamilalisp: missing COOP/COEP rejected');
} finally {
  await page.close();
  await browser.close();
}
