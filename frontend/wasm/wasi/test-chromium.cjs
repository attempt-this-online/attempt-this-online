// Start a static server serving frontend/public with staged assets first.
// ATO_TEST_URL=http://127.0.0.1:8000/ ATO_TEST_CDP=http://127.0.0.1:9222 \
// node frontend/wasm/wasi/test-chromium.cjs
const assert = require('node:assert/strict');
const { chromium } = require('playwright-core');
const catalog = require('../../../languages.json');
const url = new URL(process.env.ATO_TEST_URL || 'http://127.0.0.1:8000/');

(async () => {
  const browser = process.env.ATO_TEST_CDP ? await chromium.connectOverCDP(process.env.ATO_TEST_CDP)
    : await chromium.launch({ executablePath: process.env.ATO_CHROMIUM, chromiumSandbox: true });
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    const external = [];
    page.on('request', request => {
      if (new URL(request.url()).origin !== url.origin) external.push(request.url());
    });
    await page.goto(url.href);
    async function run(language, {code, input = '', options = [], arguments: programArguments = []}) {
      return page.evaluate(({language, code, input, options, programArguments}) => new Promise((resolve, reject) => {
        const worker = new Worker(new URL('wasm/wasi-cli.js', location.href));
        const stdout = [], stderr = [];
        const timer = setTimeout(() => { worker.terminate(); reject(Error('WASI test timed out')); }, 10_000);
        function finish() { clearTimeout(timer); worker.terminate(); }
        worker.onerror = event => { finish(); reject(Error(event.message)); };
        worker.onmessage = ({ data }) => {
          if (data.type === 'stdout') stdout.push(...data.bytes);
          else if (data.type === 'stderr') stderr.push(...data.bytes);
          else if (data.type === 'done') {
            finish();
            resolve({ code: data.code, truncated: data.truncated, stdout, stderr });
          } else {
            finish();
            reject(Error(data.message));
          }
        };
        const bytes = x => typeof x === 'string' ? new TextEncoder().encode(x) : Uint8Array.from(x);
        worker.postMessage({language, code: bytes(code), input: bytes(input), options, programArguments, timeout: 10});
      }), {language, code, input, options, programArguments});
    }
    function check(result, stdout, code = 0) {
      assert.equal(result.code, code, Buffer.from(result.stderr).toString());
      assert.deepEqual(Buffer.from(result.stdout), Buffer.from(stdout));
    }
    for (const language of ['bc', 'bracmat', 'jq', 'lolcode', 'sed']) {
      const test = catalog[language].hello_world;
      check(await run(language, test), test.output);
      console.log(`ok original ${language} fixture`);
    }
    check(await run('bc', {code:'sqrt(81)\n', input:'2^16\n'}), '9\n65536\n');
    check(await run('bc', {code:'scale=4; s(1)\n', options:['-l']}), '.8414\n');
    check(await run('jq', {code:`[test("\\\\d"), $ARGS.positional[0]]`, input:'"x1"',
      options:['-c','--args'], arguments:['']}), '[true,""]\n');
    check(await run('jq', {code:'.', options:['-c'], arguments:['../input'], input:'44'}), '44\n');
    const bad = await run('jq', {code:'. +', options:['-n']});
    assert.equal(bad.code, 3);
    assert.match(Buffer.from(bad.stderr).toString(), /syntax error/);
    const stdin = await run('lolcode', {code:'HAI 1.2\nI HAS A X\nGIMMEH X\nVISIBLE X\nKTHXBYE', input:'stdin\n'});
    check(stdin, 'stdin\n');
    check(await run('sed', {code:'s/a/A/g', input:[97,0,98,0,255,10], options:['-z']}),
      [65,0,98,0,255,10]);
    const shell = await run('sed', {code:'e true',input:'x\n'});
    assert.notEqual(shell.code, 0);
    assert.match(Buffer.from(shell.stderr).toString(), /not supported/);
    const interactive = await run('lolcode', {code:'',options:['-i']});
    assert.notEqual(interactive.code, 0);
    assert.match(Buffer.from(interactive.stderr).toString(), /not supported/);
    const cap = await run('jq', {code:'("x" * 140000), (("y" * 140000) | stderr | empty)', options:['-nr']});
    assert.deepEqual(cap.truncated, [true, true]);
    assert.equal(cap.stdout.length, 128 * 1024);
    assert.equal(cap.stderr.length, 128 * 1024);
    assert.deepEqual(external, []);
    console.log('ok stdin, empty argv, regexp, cwd, exit status, both output caps, and no external fetch');
  } finally {
    await context.close();
    await browser.close();
  }
})().catch(err => { console.error(err); process.exitCode = 1; });
