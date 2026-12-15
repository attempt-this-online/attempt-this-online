// Serve a static directory containing wasm/webvm-cli.js and wasm/assets/webvm/.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright-core';

const base = new URL(process.env.ATO_TEST_URL || 'http://127.0.0.1:8000/');
if (!base.pathname.endsWith('/')) base.pathname += '/';
const endpoint = process.env.ATO_TEST_CDP;
const catalog = JSON.parse(await readFile(new URL('../../../languages.json', import.meta.url), 'utf8'));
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
  function run(language, code, { input = [], options = [], args = [] } = {}) {
    return page.evaluate(({ language, code, input, options, args, workerURL }) => new Promise((resolve, reject) => {
      const worker = new Worker(workerURL);
      const stdout = [], stderr = [];
      function finish() { clearTimeout(timer); worker.terminate(); }
      const timer = setTimeout(() => { finish(); reject(Error(`${language} worker timed out`)); }, 60_000);
      worker.onerror = event => { finish(); reject(Error(event.message)); };
      worker.onmessage = ({ data }) => {
        switch (data.type) {
          case 'stdout': stdout.push(...data.bytes); break;
          case 'stderr': stderr.push(...data.bytes); break;
          case 'done': finish(); resolve({ code: data.code, stdout, stderr, truncated: data.truncated }); break;
          case 'error': finish(); reject(Error(data.message)); break;
          default: finish(); reject(Error(`Unknown message: ${data.type}`));
        }
      };
      worker.postMessage({ language, code: new TextEncoder().encode(code), input: Uint8Array.from(input),
        options, programArguments: args, timeout: 60 });
    }), { language, code, input, options, args, workerURL: new URL('wasm/webvm-cli.js', base).href });
  }
  const bytes = text => Array.from(new TextEncoder().encode(text));
  const text = array => new TextDecoder().decode(Uint8Array.from(array));
  const done = (stdout, stderr = [], code = 0) => ({ code, stdout, stderr, truncated: [false, false] });
  for (const language of ['bqn', 'goal']) {
    const { code, output } = catalog[language].hello_world;
    assert.deepEqual(await run(language, code), done(bytes(output)), language);
  }
  const binary = [65, 0, 66, 255];
  assert.deepEqual(await run('bqn', `•Out •GetLine @
•Out 0⊑•args
•Out ≠1⊑•args
"/dev/stderr" •file.Bytes •file.Bytes "/ATO/input"
•Exit 263`, {
    input: [...bytes('hé!\n'), ...binary], options: ['-o', '2+2'], args: ['λ', ''],
  }), done(bytes('4\nhé!\nλ\n0\n'), [...bytes('hé!\n'), ...binary], 7));
  assert.deepEqual(await run('goal', `print read STDIN; say ARGS@0; say ARGS@1; say (ARGS@2)~"";
"file"print "vfs"; say read "/ATO/context/file"`, { input: binary, args: ['λ', ''] }),
  done([...binary, ...bytes('/ATO/code\nλ\n1\nvfs\n')]));
  assert.deepEqual(await run('goal', 'say 3', { options: ['-e', 'say "λ"'] }), done(bytes('λ\n')));
  for (const [language, code, error] of [
    ['bqn', '•Out ⊑⟨⟩', /Error: ⊑: Argument cannot be empty/],
    ['goal', 'panic"bad"', /goal: \/ATO\/code:1:1: bad/],
  ]) {
    const failed = await run(language, code);
    assert.equal(failed.code, 1);
    assert.deepEqual(failed.stdout, []);
    assert.match(text(failed.stderr), error);
  }
  for (const [language, repeat] of [
    ['bqn', (out, err) => `"/dev/stdout" •file.Bytes ${out}⥊120\n"/dev/stderr" •file.Bytes ${err}⥊121`],
    ['goal', (out, err) => `print ("x"*${out}); STDERR print ("y"*${err})`],
  ]) {
    for (const [out, err] of [[131073, 131072], [131072, 131073]]) {
      const flood = await run(language, repeat(out, err));
      assert.equal(flood.code, 0);
      assert.equal(flood.stdout.length, 131072);
      assert.equal(flood.stderr.length, 131072);
      assert.ok(flood.stdout.every(byte => byte === 120));
      assert.ok(flood.stderr.every(byte => byte === 121));
      assert.deepEqual(flood.truncated, [out > 131072, err > 131072]);
    }
  }
  assert.deepEqual(escaped, [], 'No code execution endpoints or third-party assets');
  console.log('ok CBQN and Goal browser Workers: catalog examples, flags, argv, byte stdio, VFS, status, and both caps');
  await context.close();
} finally {
  await browser.close();
}
