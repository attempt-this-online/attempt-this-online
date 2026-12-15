import { chromium } from 'playwright-core';
import { readFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
const b = process.env.ATO_TEST_CDP
  ? await chromium.connectOverCDP(process.env.ATO_TEST_CDP)
  : await chromium.launch({ executablePath: process.env.ATO_CHROMIUM, chromiumSandbox: true });
const context = await b.newContext();
const page = await context.newPage();
const base = new URL(process.env.ATO_TEST_URL || 'http://127.0.0.1:8000/');
if (!base.pathname.endsWith('/')) base.pathname += '/';
const requests = [];
context.on('request', request => requests.push(request.url()));
const catalog = JSON.parse(await readFile(new URL('../../../languages.json', import.meta.url), 'utf8'));
const fixture = catalog.elm.hello_world;
await page.goto(base.href);
async function execute(code, input = '', options = [], programArguments = []) {
  const started = Date.now();
  const result = await page.evaluate(({base,code,input,options,programArguments}) => new Promise((resolve,reject) => {
    const w = new Worker(new URL('wasm/elm-cli.js', base));
    const timeout = setTimeout(() => {w.terminate();reject(Error('timeout'));}, 25000);
    const out = [], err = [];
    function settle() {clearTimeout(timeout);w.terminate();}
    w.onerror = e => {settle();reject(Error(e.message));};
    w.onmessage = ({data}) => {
      if (data.type === 'stdout') out.push(...data.bytes);
      else if (data.type === 'stderr') err.push(...data.bytes);
      else if (data.type === 'error') {settle();reject(Error(data.message));}
      else if (data.type === 'done') {
        settle();
        resolve({...data,stdoutBytes:out.length,stdout:new TextDecoder().decode(Uint8Array.from(out)),stderr:new TextDecoder().decode(Uint8Array.from(err))});
      }
    };
    w.postMessage({language:'elm', code: new TextEncoder().encode(code), input: new TextEncoder().encode(input), options, programArguments, timeout:25});
  }), {base:base.href,code,input,options,programArguments});
  console.log(`Elm exit ${result.code}, ${result.stdoutBytes} stdout bytes, ${Date.now()-started} ms`);
  return result;
}
try {
 // The upstream fixture is xfailed; native elm-line actually prints "hello\n".
 const r = await execute(fixture.code, fixture.input, fixture.options, fixture.arguments);
 assert.equal(r.code,0); assert.equal(r.stdout,'hello\n');
 const square = await execute('main = Interact.onInts (\\n -> n * n)', '3\r\n\r-2\n💫', [], ['ignored']);
 assert.equal(square.code,0); assert.equal(square.stdout,'9\nError: Cannot parse  as Int!\n4\nError: Cannot parse 💫 as Int!\n');
 const alternate = await execute('this is ignored', 'main = Interact.onLines identity', ['/ATO/input', 'ignored']);
 assert.equal(alternate.code,0); assert.equal(alternate.stdout,'main = Interact.onLines identity\n');
 const wide = await execute(`f n =\n    case n of\n        0xFFFFFFFF -> String.fromInt 4294967296\n        _ -> "x"\nmain = Interact.onLines (\\_ -> f 4294967295)`, 'whatever\n');
 assert.equal(wide.code,0); assert.equal(wide.stdout,'4294967296\n');
 const bad = await execute('main = Interact.onLines (\\n -> n + 4)', 'ignored\n');
 assert.equal(bad.code,1); assert.equal(bad.stdout,''); assert.match(bad.stderr,/TYPE MISMATCH/);
 const missing = await execute('main = Interact.onLines identity', '', ['']);
 assert.equal(missing.code,2); assert.equal(missing.stderr,'[elm-line] No file name given\n');
 const large = await execute('main = Interact.onLines (\\_ -> String.repeat 45000 "♥")', 'once\n');
 assert.equal(large.code,0); assert.equal(large.stdoutBytes,128*1024); assert.deepEqual(large.truncated,[true,false]);
 const timer = await execute(`import Process\nimport Task\ntype Msg = Wake\nmain : Program () () Msg\nmain = Platform.worker\n    { init = \\_ -> ((), Task.perform (\\_ -> Wake) (Process.sleep 30))\n    , update = \\_ () -> ((), Interact.put "after timer")\n    , subscriptions = \\_ -> Sub.none\n    }`);
 assert.equal(timer.code,0,timer.stderr); assert.equal(timer.stdout,'after timer\n');
 assert.ok(requests.every(url => url.startsWith(base) || url.startsWith(`blob:${base}`)), JSON.stringify(requests));
} finally { await context.close(); await b.close(); }
