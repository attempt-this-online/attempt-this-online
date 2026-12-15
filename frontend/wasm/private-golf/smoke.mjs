// Serve the output of a private stager on loopback only.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright-core';

const base = new URL(process.env.ATO_TEST_URL || 'http://127.0.0.1:8000/');
assert.ok(['localhost', '127.0.0.1', '[::1]'].includes(base.hostname), 'private probe is loopback-only');
if (!base.pathname.endsWith('/')) base.pathname += '/';
const endpoint = process.env.ATO_TEST_CDP;
const selection = process.argv.slice(2);
assert.ok(selection.every(id => ['j_uby', 'k_ktye', 'k_ktye_batch'].includes(id)), 'unknown profile');
const selected = id => !selection.length || selection.includes(id);
const catalog = JSON.parse(await readFile(new URL('../../../languages.json', import.meta.url), 'utf8'));
const ktyeLegacy = JSON.parse(await readFile(new URL('./ktye-legacy-fixture.json', import.meta.url), 'utf8'));
const browser = endpoint
  ? await chromium.connectOverCDP(endpoint)
  : await chromium.launch({ executablePath: process.env.ATO_CHROMIUM, chromiumSandbox: true });
try {
  const context = await browser.newContext();
  const escaped = [];
  await context.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin === base.origin && !url.pathname.includes('/api/')) return route.continue();
    escaped.push(url.href);
    return route.abort();
  });
  const page = await context.newPage();
  await page.goto(base.href);
  function run(language, code, { input = [], options = [], args = [], deadline = 60_000, stopAfterStdout = false, worker = language } = {}) {
    return page.evaluate(({ language, code, input, options, args, deadline, stopAfterStdout, workerURL }) => new Promise((resolve, reject) => {
      const worker = new Worker(workerURL);
      const stdout = [], stderr = [];
      function finish() { clearTimeout(timer); worker.terminate(); }
      const timer = setTimeout(() => { finish(); reject(Error(`${language} worker timed out`)); }, deadline);
      worker.onerror = event => { finish(); reject(Error(event.message)); };
      worker.onmessage = ({ data }) => {
        switch (data.type) {
          case 'stdout':
            if (!(data.bytes instanceof Uint8Array)) { finish(); reject(Error('stdout was not bytes')); break; }
            stdout.push(...data.bytes);
            if (stopAfterStdout) { finish(); resolve({ stopped: true, stdout }); }
            break;
          case 'stderr':
            if (!(data.bytes instanceof Uint8Array)) { finish(); reject(Error('stderr was not bytes')); break; }
            stderr.push(...data.bytes);
            break;
          case 'done': finish(); resolve({ code: data.code, stdout, stderr, truncated: data.truncated }); break;
          case 'error': finish(); reject(Error(data.message)); break;
          default: finish(); reject(Error(`Unknown message: ${data.type}`));
        }
      };
      worker.postMessage({ language, code: new TextEncoder().encode(code), input: Uint8Array.from(input),
        options, programArguments: args, timeout: 60 });
    }), { language, code, input, options, args, deadline, stopAfterStdout, workerURL: new URL(`${worker}.js`, base).href });
  }
  const bytes = text => Array.from(new TextEncoder().encode(text));
  const text = array => new TextDecoder().decode(Uint8Array.from(array));
  const done = (stdout, stderr = [], code = 0) => ({ code, stdout, stderr, truncated: [false, false] });
  if (selected('j_uby')) {
    const hello = catalog.j_uby.hello_world;
    assert.deepEqual(await run('j_uby', hello.code), done(bytes(hello.output)));
    assert.deepEqual(await run('j_uby', `p((:+ & 2) ^ 40); p ARGV; STDOUT.binmode.write(STDIN.binmode.read); warn Dir.pwd; exit 7`,
      { input: [0, 255], args: ['λ', ''] }), done([...bytes('42\n["λ", ""]\n'), 0, 255], bytes('/ATO/context\n'), 7));
    const files = await run('j_uby', `STDOUT.binmode; STDOUT.write(File.binread('/ATO/options')); STDOUT.write(File.binread('/ATO/arguments')); p ARGV; puts "x"`,
      { options: ['-w'], args: ['λ', ''] });
    assert.deepEqual(files.stdout, bytes('-w\0λ\0\0["λ", ""]\nx\n'));
    assert.equal(files.code, 0);
    assert.deepEqual(await run('j_uby', 'p defined?(Fixnum); puts RUBY_VERSION', { options: ['-e', 'puts :option'] }),
      done(bytes('option\n')));
    const syntax = await run('j_uby', 'def broken(');
    assert.equal(syntax.code, 1);
    assert.deepEqual(syntax.stdout, []);
    assert.match(text(syntax.stderr), /\/ATO\/code.*(?:SyntaxError|syntax error)/s);
    const cap = await run('j_uby', `STDOUT.write('a'*131073); STDERR.write('b'*131073)`);
    assert.equal(cap.code, 0);
    assert.deepEqual(cap.truncated, [true, true]);
    assert.equal(cap.stdout.length, 131072);
    assert.equal(cap.stderr.length, 131072);
    assert.ok(cap.stdout.every(n => n === 97) && cap.stderr.every(n => n === 98));
    const stopped = await run('j_uby', `STDOUT.sync = true; print 'r'*4096; loop {}`, { stopAfterStdout: true });
    assert.deepEqual(stopped, { stopped: true, stdout: Array(4096).fill(114) });
    assert.deepEqual(await run('j_uby', hello.code), done(bytes(hello.output)));
    console.log('ok J-uby: exact catalog, real extension, byte stdio, option/argv files, options, cwd, diagnostics, output cap, cancellation, exit 7');
  }
  if (selected('k_ktye')) {
    assert.deepEqual(await run('k_ktye', '', { options: ['-e', '2+3'] }), done(bytes('5\n')));
    const kh = ktyeLegacy;
    // -e explicitly evaluates code, unlike the unmodified /ATO/code file invocation.
    assert.deepEqual(await run('k_ktye', kh.code, { args: ['-e', '3+4'] }), done(bytes('7\n')));
    await assert.rejects(run('k_ktye', kh.code, { deadline: 5000 }), /k_ktye worker timed out/);
    console.log('ok K: -e executes; default ATO catalog invocation timed out; no script compatibility claim');
  }
  if (selection.includes('k_ktye_batch')) {
    const { testKBatch } = await import('./k-batch-cases.mjs');
    await testKBatch((code, opts) => run('k_ktye', code, { ...opts, worker: 'k_ktye_batch' }), ktyeLegacy);
  }
  assert.deepEqual(escaped, []);
  await context.close();
} finally { await browser.close(); }
