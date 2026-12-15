// Serve a directory containing wasm/filters.js and wasm/assets/filters/ before running.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright-core';

const base = new URL(process.env.ATO_TEST_URL || 'http://127.0.0.1:8000/');
if (!base.pathname.endsWith('/')) base.pathname += '/';
const catalog = JSON.parse(await readFile(new URL('../../../languages.json', import.meta.url), 'utf8'));
const endpoint = process.env.ATO_TEST_CDP;
const browser = endpoint
  ? await chromium.connectOverCDP(endpoint)
  : await chromium.launch({ executablePath: process.env.ATO_CHROMIUM, chromiumSandbox: true });
const context = await browser.newContext();
const page = await context.newPage();
const escaped = [];
page.on('request', request => {
  const url = new URL(request.url());
  if (url.origin !== base.origin || url.pathname.includes('/api/')) escaped.push(request.url());
});
page.on('websocket', socket => escaped.push(socket.url()));
const text = value => Array.from(new TextEncoder().encode(value));
const limit = 128 * 1024;

async function check(language, code, expected, { input = '', options = [], argv = [], status = 0,
  diagnostic = '', truncated = [false, false] } = {}) {
  const result = await page.evaluate(({ url, language, code, input, options, argv }) => new Promise((resolve, reject) => {
    const worker = new Worker(url);
    const timeout = setTimeout(() => { worker.terminate(); reject(Error('Worker timed out')); }, 20_000);
    const finish = () => { clearTimeout(timeout); worker.terminate(); };
    const out = [], err = [];
    worker.onerror = event => { finish(); reject(Error(event.message)); };
    worker.onmessage = ({ data }) => {
      switch (data.type) {
        case 'stdout': out.push(...data.bytes); return;
        case 'stderr': err.push(...data.bytes); return;
        case 'done': finish(); resolve({ out, err, status: data.code, truncated: data.truncated }); return;
        case 'error': finish(); reject(Error(data.message)); return;
        default: finish(); reject(Error(`Unexpected result: ${data.type}`));
      }
    };
    worker.postMessage({ language, code: Uint8Array.from(code), input: Uint8Array.from(input),
      options, programArguments: argv, timeout: 20 });
  }), { url: new URL('wasm/filters.js', base).href, language, code: text(code),
    input: typeof input === 'string' ? text(input) : input, options, argv });
  assert.equal(result.status, status, `${language} exit status`);
  assert.deepEqual(result.truncated, truncated, `${language} truncation`);
  assert.deepEqual(result.out, typeof expected === 'string' ? text(expected) : expected, `${language} stdout`);
  assert.deepEqual(result.err, text(diagnostic), `${language} stderr`);
}

try {
  await page.goto(base.href);
  for (const language of ['dc', 'awk', 'tcl']) {
    const fixture = catalog[language].hello_world;
    await check(language, fixture.code, fixture.output, {
      input: fixture.input, options: fixture.options, argv: fixture.arguments,
    });
    console.log(`ok ${language} catalog fixture`);
  }
  await check('dc', '? p', '42\n-408\n', { input: '_12 34 *\n', options: ['-e', '42 p'] });
  await check('dc', '1 0 / p', '0\n', { diagnostic: 'dc: divide by zero\n' });
  await check('awk', '{print prefix, $2, ARGV[1]}', 'tag pi -\ntag ü -\n', {
    input: 'x:pi\ny:ü\n', options: ['-F:', '-v', 'prefix=tag'], argv: ['-'],
  });
  await check('awk', 'BEGIN {printf "%c%c", 0, 255; exit 7}', [0, 255], { options: ['-b'], status: 7 });
  await check('awk', 'BEGIN {print 1 > "/inet/tcp/0/127.0.0.1/9"}', '', { status: 2,
    diagnostic: "awk: /ATO/code:1: fatal: cannot redirect to `/inet/tcp/0/127.0.0.1/9': No such file or directory\n",
  });
  await check('awk', 'BEGIN {for (i=0;i<140000;++i) printf "A"; print "B" > "/dev/stderr"}',
    'A'.repeat(limit), { diagnostic: 'B\n', truncated: [true, false] });
  await check('tcl', 'puts [list $argv0 $argc $argv [pwd] [read stdin]]; exit 7',
    '/ATO/code 2 {{} {ü x}} /ATO/context {input\n}\n', { input: 'input\n', argv: ['', 'ü x'], status: 7 });
  await check('tcl', 'fconfigure stdin -translation binary; fconfigure stdout -translation binary; puts -nonewline [read stdin]',
    [0, 255, 1, 13, 10], { input: [0, 255, 1, 13, 10] });
  await check('tcl', 'puts [catch {socket 127.0.0.1 9}]; puts [catch {exec echo nope}]', '1\n1\n');
  await check('tcl', 'puts [info patchlevel]; puts [encoding system]', '9.0.2\nutf-8\n');
  assert.deepEqual(escaped, [], 'worker made unexpected requests');
  console.log('ok filters options, argv, byte streams, exit status, caps, host API denials');
} finally {
  await context.close();
  await browser.close();
}
