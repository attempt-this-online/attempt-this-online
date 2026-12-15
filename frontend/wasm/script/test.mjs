// Serve a static tree with wasm/script.js and wasm/assets/script/ before running this test.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright-core';

const catalog = JSON.parse(await readFile(new URL('../../../languages.json', import.meta.url), 'utf8'));
const base = new URL(process.env.ATO_TEST_URL || 'http://127.0.0.1:8000/');
if (!base.pathname.endsWith('/')) base.pathname += '/';
const browser = process.env.ATO_TEST_CDP
  ? await chromium.connectOverCDP(process.env.ATO_TEST_CDP)
  : await chromium.launch({ executablePath: process.env.ATO_CHROMIUM, chromiumSandbox: true });
try {
  const context = await browser.newContext();
  const escaped = [];
  context.on('request', request => {
    const url = new URL(request.url());
    if (url.origin !== base.origin || url.pathname.includes('/api/')) escaped.push(request.url());
  });
  const page = await context.newPage();
  await page.goto(base.href);
  async function execute(language, code, params = {}) {
    return page.evaluate(({ url, language, code, params }) => new Promise((resolve, reject) => {
      const worker = new Worker(url);
      const out = [], err = [];
      function finish() { clearTimeout(timer); worker.terminate(); }
      const timer = setTimeout(() => { finish(); reject(Error(`${language} timed out`)); }, 15_000);
      worker.onerror = event => { finish(); reject(Error(event.message)); };
      worker.onmessage = ({ data }) => {
        switch (data.type) {
          case 'stdout':
            if (params.stopAfterOutput) { finish(); resolve({ stopped: true, bytes: data.bytes.length }); }
            else out.push(...data.bytes);
            break;
          case 'stderr': err.push(...data.bytes); break;
          case 'error': finish(); reject(Error(data.message)); break;
          case 'done': {
            finish();
            const decode = bytes => new TextDecoder().decode(Uint8Array.from(bytes));
            resolve({ code: data.code, truncated: data.truncated, stdout: decode(out), stderr: decode(err), bytes: out.length });
            break;
          }
          default: finish(); reject(Error('Unexpected message'));
        }
      };
      const encode = bytes => typeof bytes === 'string' ? new TextEncoder().encode(bytes) : Uint8Array.from(bytes);
      worker.postMessage({ language, code: encode(code), input: encode(params.input || ''),
        options: params.options || [], programArguments: params.programArguments || [], timeout: 15 });
    }), { url: new URL('wasm/script.js', base).href, language, code, params });
  }
  function expect(result, stdout, code = 0, stderr = '') {
    assert.deepEqual(result, { code, truncated: [false, false], stdout, stderr, bytes: Buffer.byteLength(stdout) });
  }
  for (const language of ['knight', 'k_ok']) {
    const fixture = catalog[language].hello_world;
    expect(await execute(language, fixture.code), fixture.output);
  }
  expect(await execute('knight', '; O P Q 263', {
    input: 'élan\r\nnext\n', options: ['ignored'], programArguments: ['', 'ignored'],
  }), '��lan\n', 7); // The original Knight decodes each input byte separately.
  expect(await execute('knight', '; O P ; O P O P', { input: [65, 0, 66, 10] }), 'A\nB\n\n');
  expect(await execute('knight', 'O'), '', 1, "Knight Error: Missing argument 1 for func 'O'\n");
  const noShell = await execute('knight', 'O $ "echo forbidden"');
  assert.equal(noShell.code, 1);
  assert.equal(noShell.stdout, '');
  assert.match(noShell.stderr, /Knight shell commands are unavailable in the browser/);
  expect(await execute('k_ok', 'x', { programArguments: ['', 'sp ace', '𐍈'] }), '(()\n "sp ace"\n 0x0048)\n');
  expect(await execute('k_ok', '0:`', { input: 'élan\nnot read\n' }), '0xe96c616e\n');
  expect(await execute('k_ok', '1:`', { input: '{"a":1,"b":[2,3]}\n' }), '[a:1;b:2 3]\n');
  expect(await execute('k_ok', '"file.txt" 0:"a";0:"file.txt"'), ',,"a"\n');
  const scopedFile = await execute('k_ok', '0:"file.txt"');
  assert.equal(scopedFile.code, 1);
  assert.match(scopedFile.stderr, /ENOENT.*\/ATO\/context\/file\.txt/);
  const optionIsFile = await execute('k_ok', '2+2', { options: ['--not-a-flag'] });
  assert.equal(optionIsFile.code, 1);
  assert.match(optionIsFile.stderr, /ENOENT.*'--not-a-flag'/);
  const capped = await execute('knight', 'O * "é" 100000');
  assert.equal(capped.code, 0);
  assert.equal(capped.stdout, 'é'.repeat(65536));
  assert.equal(capped.bytes, 128 * 1024);
  assert.deepEqual(capped.truncated, [true, false]);
  assert.deepEqual(await execute('knight', '; O * "x" 4096 W T N', { stopAfterOutput: true }), { stopped: true, bytes: 4096 });
  expect(await execute('knight', 'O "fresh"'), 'fresh\n');
  assert.deepEqual(escaped, [], 'No execution endpoint or third-party requests');
  console.log('ok Knight and oK catalog fixtures, CLI/UTF-8/EOF/argv/VFS/status, limits and Worker termination');
  await context.close();
} finally {
  await browser.close();
}
