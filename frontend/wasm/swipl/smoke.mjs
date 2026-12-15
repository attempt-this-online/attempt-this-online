import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { join } from 'node:path';
import { chromium } from 'playwright-core';

const assets = process.argv[2];
assert(assets, 'Usage: node frontend/wasm/swipl/smoke.mjs STAGED_ASSET_DIRECTORY');
const catalog = JSON.parse(await readFile(new URL('../../../languages.json', import.meta.url)));
const hello = catalog.prolog_swi.hello_world;
const routes = new Map([
  ['/wasm/swipl.js', [new URL('../../public/wasm/swipl.js', import.meta.url), 'text/javascript']],
  ...Object.entries({ 'swipl-web.js': 'text/javascript', 'swipl-web.wasm': 'application/wasm', 'swipl-web.data': 'application/octet-stream' })
    .map(([name, mime]) => [`/wasm/assets/swipl/${name}`, [join(assets, name), mime]]),
]);
const unexpectedRequests = [];
const server = createServer(async (req, res) => {
  res.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; connect-src 'self'");
  if (req.url === '/') return res.setHeader('Content-Type', 'text/html').end('<!doctype html><title>SWI-Prolog smoke</title>');
  const route = routes.get(req.url);
  if (route) {
    try { return res.setHeader('Content-Type', route[1]).end(await readFile(route[0])); }
    catch (error) { res.statusCode = 500; return res.end(String(error)); }
  }
  unexpectedRequests.push(req.url);
  res.statusCode = 404;
  res.end();
});
server.listen(0, '127.0.0.1');
await once(server, 'listening');
let browser;
let context;
try {
  browser = process.env.ATO_CHROMIUM_CDP
    ? await chromium.connectOverCDP(process.env.ATO_CHROMIUM_CDP)
    : await chromium.launch({ executablePath: process.env.ATO_CHROMIUM, chromiumSandbox: true });
  context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  const execute = (code, { input = [], options = [], programArguments = [], cancelOnOutput = false } = {}) =>
    page.evaluate(({ code, input, options, programArguments, cancelOnOutput }) => new Promise((resolve, reject) => {
      const worker = new Worker('/wasm/swipl.js');
      const stdout = [];
      const stderr = [];
      const timeout = 10000;
      const finish = (error, data) => {
        worker.terminate();
        clearTimeout(timer);
        if (error) reject(error);
        else resolve({ ...data, stdout, stderr });
      };
      const timer = setTimeout(() => finish(new Error('Worker timed out')), timeout);
      worker.onerror = event => finish(new Error(event.message));
      worker.onmessage = ({ data }) => {
        if (data.type === 'stdout') {
          stdout.push(...data.bytes);
          if (cancelOnOutput) finish(null, { type: 'cancelled' });
        } else if (data.type === 'stderr') stderr.push(...data.bytes);
        else finish(null, data);
      };
      worker.postMessage({ language: 'prolog_swi', code: new TextEncoder().encode(code), input: Uint8Array.from(input), options, programArguments, timeout });
    }), { code, input, options, programArguments, cancelOnOutput });
  const bytes = text => Array.from(Buffer.from(text));
  const done = (stdout = [], stderr = [], code = 0, truncated = [false, false]) => ({ type: 'done', code, truncated, stdout, stderr });

  assert.deepEqual(await execute(hello.code), done(bytes(hello.output)));
  assert.deepEqual(await execute('main :- current_prolog_flag(argv, Argv), maplist(writeln, Argv).', {
    options: ['/ATO/code.pl', '-g', 'main', '-t', 'halt', '--'], programArguments: ['one', '', '三'],
  }), done(bytes('one\n\n三\n/ATO/code\n')));
  assert.deepEqual(await execute('?- set_stream(user_input, encoding(octet)), set_stream(user_output, encoding(octet)), get_byte(B), put_byte(B), get_byte(C), put_byte(C), get_byte(E), format(user_error, \'~d~n\', [E]), halt(7).', { input: [0, 255] }), done([0, 255], bytes('-1\n'), 7));
  assert.deepEqual(await execute("?- working_directory(Cwd,Cwd), writeln(Cwd), exists_file('/ATO/code.pl'), open('/ATO/input',read,S,[type(binary)]), get_byte(S,B), close(S), writeln(B), halt.", { input: [42] }), done(bytes('/ATO/context/\n42\n')));
  assert.deepEqual(await execute(':- use_module(library(clpfd)).\n?- X in 4..6, X #> 5, label([X]), writeln(X), halt.'), done(bytes('6\n')));
  assert.deepEqual(await execute(':- use_module(library(clpq)).\n?- { X = 21/2 }, writeln(X), halt.'), done(bytes('21r2\n')));
  assert.deepEqual(await execute(':- use_module(library(isub)).\n?- isub(foo, foo, S, [substring_threshold(0)]), writeln(S), halt.'), done(bytes('1.0\n')));
  assert.deepEqual(await execute('?- halt(123).'), done([], [], 123));
  assert.deepEqual(await execute('?- forall(between(1,140001,_),(put_char(user_output, a),put_char(user_error, b))), halt.'), done(Array(131072).fill(97), Array(131072).fill(98), 0, [true, true]));
  assert.deepEqual(await execute(':- use_module(library(wasm)).\n?- (catch(js_eval(\'fetch("/test-bridge")\', _), _, fail) -> writeln(unsafe) ; writeln(blocked)), halt.'), done(bytes('blocked\n')));
  const cancelled = await execute('?- forall(between(1,8192,_),put_char(a)), flush_output, (repeat, fail).', { cancelOnOutput: true });
  assert.equal(cancelled.type, 'cancelled');
  assert.equal(cancelled.stdout.length, 4096);
  assert.deepEqual(await execute(hello.code), done(bytes(hello.output)));
  assert.deepEqual(unexpectedRequests.filter(url => url !== '/favicon.ico'), []);
  console.log('SWI-Prolog: strict-CSP Chromium fixture, argv, byte streams, VFS, CLP(FD/Q), isub, exit, caps, blocked JS interop, and cancellation passed');
} finally {
  try { await context?.close(); await browser?.close(); }
  finally { server.close(); }
}
