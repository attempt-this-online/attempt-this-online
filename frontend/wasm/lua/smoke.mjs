// Serve frontend/public (or any staging directory with the matching wasm/ subtree).
// ATO_TEST_URL=http://127.0.0.1:8000/ ATO_TEST_CDP=http://127.0.0.1:9222 node frontend/wasm/lua/smoke.mjs
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';

const base = new URL(process.env.ATO_TEST_URL || 'http://127.0.0.1:8000/');
if (!base.pathname.endsWith('/')) base.pathname += '/';
const endpoint = process.env.ATO_TEST_CDP;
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
  function run(code, { input = [], options = [], args = [] } = {}) {
    return page.evaluate(({ code, input, options, args, workerURL }) => new Promise((resolve, reject) => {
      const worker = new Worker(workerURL);
      const stdout = [], stderr = [];
      function finish() { clearTimeout(timer); worker.terminate(); }
      const timer = setTimeout(() => { finish(); reject(Error('Lua worker timed out')); }, 10_000);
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
      worker.postMessage({ language: 'lua', code: new TextEncoder().encode(code), input: Uint8Array.from(input),
        options, programArguments: args, timeout: 10 });
    }), { code, input, options, args, workerURL: new URL('wasm/native-lua.js', base).href });
  }
  const bytes = text => Array.from(new TextEncoder().encode(text));
  assert.deepEqual(await run('print "Hello, World!"'), {
    code: 0, stdout: bytes('Hello, World!\n'), stderr: [], truncated: [false, false],
  });
  const result = await run(`
    assert(arg[-4]=='lua' and arg[-3]=='-e' and arg[-2]=='prefix=41' and arg[-1]=='--')
    assert(arg[0]=='/ATO/code' and arg[1]=='α' and arg[2]=='')
    assert(package.loaded.lfs==nil)
    local lfs=require('lfs')
    assert(lfs.currentdir()=='/ATO/context' and lfs.mkdir('sub'))
    local file=assert(io.open('sub/file','wb'))
    file:write('xyz'); file:close()
    assert(lfs.attributes('sub/file','size')==3)
    assert(lfs.chdir('sub'))
    local names={}
    for name in lfs.dir('.') do names[name]=true end
    assert(names.file and io.stdin:seek('set',1)==1)
    io.stdout:write(io.read('a'))
    io.stderr:write(string.char(255,0,13,10))
    print(prefix+1)
    os.exit(263)
  `, { input: [1, 0, 255, 10, 13, 65], options: ['-e', 'prefix=41'], args: ['α', ''] });
  assert.deepEqual(result, { code: 7, stdout: [0, 255, 10, 13, 65, ...bytes('42\n')],
    stderr: [255, 0, 13, 10], truncated: [false, false] });
  const failure = await run("error('expected failure')");
  assert.equal(failure.code, 1);
  assert.match(new TextDecoder().decode(Uint8Array.from(failure.stderr)), /lua: \/ATO\/code:1: expected failure/);
  for (const [out, err] of [[131073, 131072], [131072, 131073]]) {
    const flood = await run(`io.write(('x'):rep(${out})); io.stderr:write(('y'):rep(${err}))`);
    assert.equal(flood.code, 0);
    assert.equal(flood.stdout.length, 131072);
    assert.equal(flood.stderr.length, 131072);
    assert.ok(flood.stdout.every(byte => byte === 120));
    assert.ok(flood.stderr.every(byte => byte === 121));
    assert.deepEqual(flood.truncated, [out > 131072, err > 131072]);
  }
  assert.deepEqual(escaped, [], 'No code execution endpoint or third-party asset requests');
  console.log('ok Lua browser worker: CLI flags/argv, seekable binary stdin, binary stdout/stderr, exit status, LuaFileSystem, and truncation');
  await context.close();
} finally {
  await browser.close();
}
