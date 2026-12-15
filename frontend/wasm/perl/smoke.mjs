// Serve a static tree with wasm/perl.js and wasm/assets/perl; see README.md.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from '../../node_modules/playwright-core/index.mjs';

const base = new URL(process.env.ATO_TEST_URL || 'http://127.0.0.1:8000/');
if (!base.pathname.endsWith('/')) base.pathname += '/';
const catalog = JSON.parse(await readFile(new URL('../../../languages.json', import.meta.url), 'utf8'));
const browser = process.env.ATO_TEST_CDP ? await chromium.connectOverCDP(process.env.ATO_TEST_CDP) :
  await chromium.launch({ executablePath: process.env.ATO_CHROMIUM, chromiumSandbox: true });
try {
  const context = await browser.newContext();
  const unexpected = [];
  const expected = new Set(['', 'favicon.ico', 'wasm/perl.js',
    ...['emperl.data', 'emperl.wasm', 'emperl.js', 'slashes'].map(file => `wasm/assets/perl/${file}`),
  ].map(path => new URL(path, base).href));
  context.on('request', request => { if (!expected.has(request.url())) unexpected.push(request.url()); });
  const page = await context.newPage();
  await page.goto(base.href);
  page.on('websocket', socket => unexpected.push(socket.url()));
  async function execute(language, code, options = [], input = '', programArguments = [], cancel = false) {
    const result = await page.evaluate(({ url, language, code, input, options, programArguments, cancel }) => new Promise((resolve, reject) => {
      const out = [], err = [];
      const worker = new Worker(url);
      const timer = setTimeout(() => { finish(); reject(new Error('Perl worker timed out')); }, 25000);
      function finish() { clearTimeout(timer); worker.terminate(); }
      worker.onerror = event => { finish(); reject(new Error(event.message)); };
      worker.onmessage = ({ data }) => {
        switch (data.type) {
          case 'stdout':
            out.push(...data.bytes);
            if (cancel) { finish(); resolve({ stopped: true, out }); }
            break;
          case 'stderr': err.push(...data.bytes); break;
          case 'done': finish(); resolve({ code: data.code, out, err, truncated: data.truncated }); break;
          case 'error': finish(); reject(new Error(data.message)); break;
          default: finish(); reject(new Error('Unexpected message'));
        }
      };
      const encode = value => Array.isArray(value) ? Uint8Array.from(value) : new TextEncoder().encode(value);
      worker.postMessage({ language, code: encode(code), input: encode(input), options, programArguments, timeout: 25 });
    }), { url: new URL('wasm/perl.js', base).href, language, code, input, options, programArguments, cancel });
    return { ...result, out: Buffer.from(result.out), err: result.err && Buffer.from(result.err) };
  }
  function expect(result, { out = '', err = '', code = 0, truncated = [false, false] } = {}) {
    assert.deepEqual(result, { out: Buffer.from(out), err: Buffer.from(err), code, truncated });
  }
  for (const language of ['perl', 'slashes']) {
    const fixture = catalog[language].hello_world;
    expect(await execute(language, fixture.code), { out: fixture.output });
    console.log(`PASS ${language} catalog fixture`);
  }
  expect(await execute('perl', 's/a/b/;', ['-p'], 'a az\n'), { out: 'b az\n' });
  expect(await execute('perl', 'print "@ARGV"', ['-e', 'print join q(|), @ARGV;'], '', ['é', '', '-x']),
         { out: '/ATO/code|é||-x' });
  expect(await execute('perl', 'print <STDIN>; print join "|", @ARGV; warn "w\\n"; exit 23', [], [0, 255, 10], ['☁', '']),
         { out: Buffer.concat([Buffer.from([0, 255, 10]), Buffer.from('☁|')]), err: 'w\n', code: 23 });
  expect(await execute('perl', 'END { print "end"; $? = 8 } print "ok"'), { out: 'okend', code: 8 });
  expect(await execute('perl', 'use Cwd; print "$^V|$ENV{PWD}|", getcwd(); open my $f, "<", "/ATO/input" or die $!; print <$f>;', [], 'abc'),
         { out: 'v5.28.1|/ATO/context|/ATO/contextabc' });
  assert.equal((await execute('perl', 'my =')).code, 255);
  console.log('PASS Perl flags, argv, byte stdin/stderr, VFS, and exit status');
  expect(await execute('slashes', '/a/b/aa', ['-d2']), { out: 'bb\n[]' });
  expect(await execute('slashes', '/a/b/aa', [], 'a', ['-']), { out: 'bbb' });
  expect(await execute('slashes', [255, 0, 92, 47, 127]), { out: [255, 0, 47, 127] });
  console.log('PASS original Slashes replacement, debug option, extra input file, and byte semantics');
  const cap = 128 * 1024;
  expect(await execute('perl', `print "o" x ${cap}; print STDERR "e" x ${cap + 1};`),
         { out: 'o'.repeat(cap), err: 'e'.repeat(cap), truncated: [false, true] });
  expect(await execute('perl', `print "o" x ${cap + 1};`), { out: 'o'.repeat(cap), truncated: [true, false] });
  const cancel = await execute('perl', '$|=1; print "ready"; while (1) {}', [], '', [], true);
  assert.equal(cancel.stopped, true);
  assert.equal(cancel.out.toString(), 'ready');
  console.log('PASS independent output caps and worker cancellation');
  const bridge = await execute('perl', 'use WebPerl qw/js/; eval { js("1 + 1") }; print $@;');
  assert.match(bridge.out.toString(), /JavaScript bridge disabled/);
  const socket = await execute('perl', 'use Socket; print socket(my $s, AF_INET, SOCK_STREAM, 0) ? "socket open" : "socket unavailable";');
  expect(socket, { out: 'socket unavailable' });
  assert.deepEqual(unexpected, []);
  console.log('PASS JS bridge and outbound sockets are disabled; all requests were static runtime assets');
} finally {
  await browser.close();
}
