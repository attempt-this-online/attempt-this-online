// Serve a static tree with wasm/ruby.js and wasm/assets/ruby; see README.md.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright-core';

const base = new URL(process.env.ATO_TEST_URL || 'http://127.0.0.1:8000/');
if (!base.pathname.endsWith('/')) base.pathname += '/';
const catalog = JSON.parse(await readFile(new URL('../../../languages.json', import.meta.url), 'utf8'));
const browser = process.env.ATO_TEST_CDP ? await chromium.connectOverCDP(process.env.ATO_TEST_CDP) :
  await chromium.launch({ executablePath: process.env.ATO_CHROMIUM, chromiumSandbox: true });
try {
  const escaped = [];
  const context = await browser.newContext();
  context.on('request', request => {
    if (new URL(request.url()).origin !== base.origin || request.url().includes('/api/')) escaped.push(request.url());
  });
  const page = await context.newPage();
  await page.goto(base.href);
  async function execute(language, code, options = [], input = '', programArguments = [], cancel = false) {
    return page.evaluate(({ url, language, code, options, input, programArguments, cancel }) => new Promise((resolve, reject) => {
      const out = [], err = [];
      const worker = new Worker(url);
      let stop = null;
      const timeout = setTimeout(() => { finish(); reject(Error('Ruby worker timed out')); }, 25000);
      function finish() { clearTimeout(timeout); clearTimeout(stop); worker.terminate(); }
      worker.onerror = event => { finish(); reject(Error(event.message)); };
      worker.onmessage = ({ data }) => {
        switch (data.type) {
          case 'stdout':
            out.push(...data.bytes);
            if (cancel && stop === null) stop = setTimeout(() => { finish(); resolve({ stopped: true }); }, 10);
            break;
          case 'stderr': err.push(...data.bytes); break;
          case 'done': finish(); resolve({ code: data.code, out, err, truncated: data.truncated }); break;
          case 'error': finish(); reject(Error(data.message)); break;
          default: finish(); reject(Error('Unexpected message'));
        }
      };
      const buf = value => Array.isArray(value) ? Uint8Array.from(value) : new TextEncoder().encode(value);
      worker.postMessage({ language, code: buf(code), input: buf(input), options, programArguments, timeout: 25 });
    }), { url: new URL('wasm/ruby.js', base).href, language, code, options, input, programArguments, cancel });
  }
  const utf8 = bytes => Buffer.from(bytes).toString('utf8');
  for (const language of ['ruby', 'brainflak', 'labyrinth']) {
    // Labyrinth does not have a catalog fixture: first golfed variant from upstream examples/hello-world.lab.
    const fixture = catalog[language].hello_world ?? {
      code: '72.101.108:..111.44.32.87.111.114.108.100.33.@', output: 'Hello, World!',
    };
    const result = await execute(language, fixture.code, fixture.options, fixture.input, fixture.arguments);
    assert.equal(result.code, 0, `${language}: ${utf8(result.err)}`);
    assert.equal(utf8(result.out), fixture.output);
    assert.deepEqual(result.err, []);
    assert.deepEqual(result.truncated, [false, false]);
    console.log(`ok ${language} hello world`);
  }
  const ruby = await execute('ruby', `
    raise unless Dir.pwd == '/ATO/context' && $0 == '/ATO/code' && !STDOUT.tty? && !STDERR.tty?
    raise unless File.binread('/ATO/options') == "-w\0".b
    raise unless File.binread('/ATO/arguments') == "\0é\0--flag\0".b
    raise unless ARGV.map(&:bytes) == [[], [195,169], [45,45,102,108,97,103]]
    input = STDIN.binmode.read
    STDIN.rewind
    raise unless File.binread('/ATO/input') == input && STDIN.read == input
    File.binwrite('scratch', input)
    STDOUT.binmode.write(File.binread('scratch'))
    STDERR.write([255,0,254].pack('C*'))
    exit 7
  `, ['-w'], [255, 0, 1, 200], ['', 'é', '--flag']);
  assert.deepEqual(ruby, { code: 7, out: [255, 0, 1, 200], err: [255, 0, 254], truncated: [false, false] });
  const fresh = await execute('ruby', 'puts File.exist?("scratch"); puts RUBY_VERSION');
  assert.equal(utf8(fresh.out), 'false\n3.4.1\n');
  const option = await execute('ruby', 'puts :never', ['-e', 'puts ARGV.join("|")'], '', ['option-first']);
  assert.equal(utf8(option.out), '/ATO/code|option-first\n');
  const brain = await execute('brainflak', '', ['-c'], '⌘a');
  assert.equal(brain.code, 0, utf8(brain.err));
  assert.equal(utf8(brain.out), '⌘a\n');
  // First example from upstream examples/cat.lab, including its no-newline EOF behavior.
  const lab = await execute('labyrinth', ',)@\n.(', [], [255, 0, 128, 10]);
  assert.equal(lab.code, 0, utf8(lab.err));
  assert.deepEqual(lab.out, [255, 0, 128, 10]);
  const limited = await execute('ruby', 'STDOUT.write("x" * 131073); STDERR.write("y" * 131073)');
  assert.deepEqual(limited.truncated, [true, true]);
  assert.equal(limited.out.length, 131072);
  assert.equal(limited.err.length, 131072);
  assert.ok(limited.out.every(value => value === 0x78));
  assert.ok(limited.err.every(value => value === 0x79));
  assert.deepEqual(await execute('ruby', 'STDOUT.sync = true; print "x" * 4096; loop {}', [], '', [], true), { stopped: true });
  const host = await execute('ruby', 'system("printf should-not-appear"); begin; require "js"; rescue LoadError; puts "no bridge"; end');
  assert.equal(host.code, 0, utf8(host.err));
  assert.equal(utf8(host.out), 'no bridge\n');
  assert.deepEqual(escaped, []);
  console.log('ok Ruby argv, isolation, byte stdio, status, native options, Brain-Flak -f, Labyrinth binary cat, output caps, worker termination and no host bridge');
} finally {
  await browser.close();
}
