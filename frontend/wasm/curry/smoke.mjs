import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright-core';

const base = new URL(process.env.ATO_TEST_URL || 'http://127.0.0.1:8000/');
if (!base.pathname.endsWith('/')) base.pathname += '/';
const catalog = JSON.parse(await readFile(new URL('../../../languages.json', import.meta.url), 'utf8'));
const limit = 128 * 1024;
const chrome = process.env.ATO_TEST_CDP
  ? await chromium.connectOverCDP(process.env.ATO_TEST_CDP)
  : await chromium.launch({ executablePath: process.env.ATO_CHROMIUM, chromiumSandbox: true });
try {
  const context = await chrome.newContext();
  const escaped = [];
  context.on('request', request => {
    const u = new URL(request.url());
    if (u.origin !== base.origin || u.pathname.startsWith('/api/')) escaped.push(u.href);
  });
  const page = await context.newPage();
  await page.goto(base.href);
  async function run(code, { input = '', options = [], args = [], waitMs = 25_000 } = {}) {
    return page.evaluate(({ url, code, input, options, args, waitMs }) => new Promise((resolve, reject) => {
      const worker = new Worker(url);
      const timeout = setTimeout(() => { worker.terminate(); reject(Error('PAKCS timed out')); }, waitMs);
      const bytes = [[], []];
      function finish() { clearTimeout(timeout); worker.terminate(); }
      worker.onerror = event => { finish(); reject(Error(event.message)); };
      worker.onmessage = ({ data }) => {
        switch (data.type) {
          case 'stdout': bytes[0].push(...data.bytes); return;
          case 'stderr': bytes[1].push(...data.bytes); return;
          case 'error': finish(); reject(Error(data.message)); return;
          case 'done': {
            finish();
            const [stdout, stderr] = bytes.map(stream => new TextDecoder().decode(Uint8Array.from(stream)));
            resolve({ code: data.code, stdout, stderr, lengths: bytes.map(s => s.length), truncated: data.truncated });
            return;
          }
          default: finish(); reject(Error('Unexpected Worker message'));
        }
      };
      const encode = s => new TextEncoder().encode(s);
      worker.postMessage({ language: 'curry_pakcs', code: encode(code), input: encode(input), options,
        programArguments: args, timeout: 25 });
    }), { url: new URL('wasm/curry-pakcs.js', base).href, code, input, options, args, waitMs });
  }
  async function success(code, output, request) {
    const result = await run(code, request);
    assert.equal(result.code, 0, result.stderr);
    assert.equal(result.stdout, output);
    assert.equal(result.stderr, '');
    assert.deepEqual(result.truncated, [false, false]);
  }
  const fixture = catalog.curry_pakcs.hello_world;
  await success(fixture.code, fixture.output, fixture);
  await success('main = (3 ? 5) :: Int', '3\n5\n');
  await success(`import Control.Search.AllValues
f 0 = 2
f 1 = 3
main = getAllValues (f (0 ? 1)) >>= print`, '[2,3]\n');
  await success(`import System.Environment
main = do
 x <- getLine
 putStrLn x
 getArgs >>= print`, 'hé🌙\n["one two","","\\233",":begin"]\n',
  { input: 'hé🌙\n', args: ['one two', '', 'é', ':begin'] });
  await success('main = writeFile "/ATO/context/x" "written" >> readFile "/ATO/context/x" >>= putStr', 'written');
  const options = await run('main = putStr "option"', { options: [':set', 'v1'] });
  assert.equal(options.code, 0, options.stderr);
  assert.match(options.stdout, /Compiling Curry program "code"[\s\S]*option$/);
  const syntax = await run('main = ,');
  assert.equal(syntax.code, 1);
  assert.equal(syntax.stdout, '');
  assert.match(syntax.stderr, /Unexpected token/);
  if (process.env.ATO_CURRY_STRESS) {
    const line = 512;
    const cap = await run(`import System.IO
xs = "${'x'.repeat(line)}"
ys = "${'y'.repeat(line)}"
loop 0 = return ()
loop n = do
 putStrLn xs
 hPutStrLn stderr ys
 loop (n - 1)
main = loop 270`, { waitMs: 180_000 });
    assert.equal(cap.code, 0, cap.stderr.slice(0, 300));
    assert.deepEqual(cap.lengths, [limit, limit]);
    assert.deepEqual(cap.truncated, [true, true]);
    assert.match(cap.stdout, /^x{512}\n/);
    assert.match(cap.stderr, /^y{512}\n/);
  }
  assert.deepEqual(escaped, []);
  console.log('PAKCS: catalog fixture, nondeterminism, imports, UTF-8/argv, VFS, options, diagnostics passed' + (process.env.ATO_CURRY_STRESS ? ' (including both output caps)' : ''));
  await context.close();
} finally {
  await chrome.close();
}
