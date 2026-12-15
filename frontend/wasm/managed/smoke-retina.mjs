// Serve the stager's output and the worker at ATO_TEST_URL; see README.md.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright-core';

const base = new URL(process.env.ATO_TEST_URL || 'http://127.0.0.1:8000/');
if (!base.pathname.endsWith('/')) base.pathname += '/';
const { retina: { hello_world: hello } } = JSON.parse(await readFile(new URL('../../../languages.json', import.meta.url), 'utf8'));
const external = process.env.ATO_TEST_CDP;
const browser = external
  ? await chromium.connectOverCDP(external)
  : await chromium.launch({ executablePath: process.env.ATO_CHROMIUM, chromiumSandbox: true });
try {
  const context = await browser.newContext();
  const page = await context.newPage();
  const escaped = [];
  page.on('request', request => {
    const url = new URL(request.url());
    if (url.origin !== base.origin || url.pathname.includes('/api/')) escaped.push(request.url());
  });
  await page.goto(base.href);
  const execute = spec => page.evaluate(({ spec, workerURL }) => new Promise((resolve, reject) => {
    const worker = new Worker(workerURL);
    const output = { stdout: [], stderr: [] };
    function finish() { clearTimeout(timer); worker.terminate(); }
    const timer = setTimeout(() => { finish(); reject(Error('Worker timed out')); }, 25_000);
    worker.onerror = event => { finish(); reject(Error(event.message)); };
    worker.onmessage = ({ data }) => {
      switch (data.type) {
        case 'stdout': case 'stderr': output[data.type].push(data.bytes); break;
        case 'error': finish(); reject(Error(data.message)); break;
        case 'done': {
          finish();
          for (const [type, chunks] of Object.entries(output)) {
            const decoder = new TextDecoder();
            output[type] = chunks.map(chunk => decoder.decode(chunk, { stream: true })).join('') + decoder.decode();
          }
          resolve({ code: data.code, truncated: data.truncated, ...output });
          break;
        }
        default: finish(); reject(Error('Unexpected message'));
      }
    };
    const encode = bytes => typeof bytes === 'string' ? new TextEncoder().encode(bytes) : Uint8Array.from(bytes);
    worker.postMessage({
      language: 'retina', code: encode(spec.code), input: encode(spec.input ?? ''),
      options: spec.options ?? [], programArguments: spec.arguments ?? [], timeout: 25,
    });
  }), { spec, workerURL: new URL('wasm/managed-retina.js', base).href });
  const okay = stdout => ({ code: 0, stdout, stderr: '', truncated: [false, false] });
  assert.deepEqual(await execute(hello), okay(hello.output));
  assert.deepEqual(await execute({ code: '(\\w+)\n<$1>', input: 'héllo 42\n', options: ['/ATO/code'], arguments: ['', 'ignored'] }),
    okay('<héllo> <42>\n'));
  assert.deepEqual(await execute({ code: [10, 0xE9] }), okay('é'));
  const missing = await execute({ ...hello, options: ['missing.ret'] });
  assert.equal(missing.code, 134);
  assert.equal(missing.stdout, '');
  assert.match(missing.stderr, /Unhandled exception\..*FileNotFoundException.*missing\.ret/);
  const limit = 128 * 1024;
  // Exercise an output limit that splits a multibyte character; the limit is in bytes.
  const large = await execute({ code: '^(.+)$\n$1', input: 'a'.repeat(limit - 1) + 'é' });
  assert.deepEqual(large, { ...okay('a'.repeat(limit - 1) + '\uFFFD'), truncated: [true, false] });
  assert.deepEqual(escaped, []);
  await context.close();
  console.log('ok retina (catalog fixture, replacement/stdin, legacy bytes, argv/error, output cap)');
} finally {
  await browser.close();
}
