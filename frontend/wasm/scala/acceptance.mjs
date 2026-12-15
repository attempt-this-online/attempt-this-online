// Run from the checkout with ATO_SCALA_URL and ATO_SCALA_CDP set (no host runner).
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from '../../node_modules/playwright-core/index.mjs';

const catalog = JSON.parse(await readFile(new URL('../../../languages.json', import.meta.url)));
const base = process.env.ATO_SCALA_URL;
const browser = await chromium.connectOverCDP(process.env.ATO_SCALA_CDP);
const page = await browser.contexts()[0].newPage();
const decoder = new TextDecoder();

function checkStatus(result, code) {
  assert.equal(result.type, 'done', JSON.stringify(result));
  assert.equal(result.code, code, decoder.decode(Uint8Array.from(result.stderr)));
}

async function run(language, code, { input = [], options = [], args = [], timeout = 60000 } = {}) {
  return page.evaluate(({ language, code, input, options, args, timeout }) => new Promise(resolve => {
    const worker = new Worker('/wasm/scala.js');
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
  const {code, output} = catalog.scala2.hello_world;
  for (let i = 1; i <= 3; i++) {
    const result = await run('scala2', code);
    checkStatus(result, 0);
    assert.equal(decoder.decode(Uint8Array.from(result.stdout)), output);
    console.log(`Scala 2 fresh catalog worker ${i}: exact stdout, exit 0`);
  }
  const args = ['hello world', '', 'λ'];
  const input = [0, 10, 128, 255];
  const io = await run('scala2', `print(args.mkString("|")); System.out.write(System.in.readAllBytes()); System.err.write(65)`, { input, args });
  checkStatus(io, 0);
  assert.deepEqual(io.stdout, [...new TextEncoder().encode(args.join('|')), ...input]);
  assert.ok(io.stderr.includes(65));
  console.log('Scala 2 preserved program argv and binary stdin/stdout');
  const invalid = await run('scala2', 'val a = )');
  checkStatus(invalid, 1);
  assert.match(decoder.decode(Uint8Array.from(invalid.stderr)), /error:/);
  const rejected = await run('scala2', '', {options: ['-version']});
  assert.equal(rejected.type, 'error');
  console.log('Scala 2 compiler diagnostic + CLI option rejection');
} finally {
  await page.close();
  await browser.close();
}
