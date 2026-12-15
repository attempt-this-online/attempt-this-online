// Run: node frontend/wasm/neko/browser.test.mjs /path/to/staged-neko-assets
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const frontend = fileURLToPath(new URL('../../', import.meta.url));
const assets = resolve(process.argv[2] ?? `${frontend}public/wasm/assets/neko`);
const language = JSON.parse(await readFile(`${frontend}../languages.json`, 'utf8')).neko;
const routes = new Map([
  ['/', ['text/html', null]],
  ['/wasm/neko.js', ['text/javascript', `${frontend}public/wasm/neko.js`]],
  ['/wasm/assets/neko/neko.js', ['text/javascript', `${assets}/neko.js`]],
  ['/wasm/assets/neko/neko.wasm', ['application/wasm', `${assets}/neko.wasm`]],
]);
const server = createServer(async (req, res) => {
  const route = routes.get(req.url);
  if (!route) { res.writeHead(404).end(); return; }
  const [type, path] = route;
  try {
    const body = path ? await readFile(path) : '<!doctype html><title>Neko fixture</title>';
    res.writeHead(200, { 'Content-Type': type }).end(body);
  } catch (error) {
    res.writeHead(500).end(String(error));
  }
});
await new Promise((ok, fail) => server.once('error', fail).listen(0, '127.0.0.1', ok));
const browser = await chromium.launch({ executablePath: process.env.ATO_TEST_CHROMIUM }).catch(error => {
  server.close(); throw error;
});
try {
  const page = await browser.newPage();
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  async function execute(code, { options = [], args = [], input = [] } = {}) {
    const result = await page.evaluate(({ code, options, args, input }) => new Promise((ok, fail) => {
      const worker = new Worker('/wasm/neko.js');
      const stdout = [];
      const stderr = [];
      const stop = () => { clearTimeout(timer); worker.terminate(); };
      const timer = setTimeout(() => { stop(); fail(new Error('Neko timed out')); }, 10_000);
      worker.onerror = event => { stop(); fail(new Error(event.message)); };
      worker.onmessage = ({ data }) => {
        if (data.type === 'stdout') stdout.push(...data.bytes);
        else if (data.type === 'stderr') stderr.push(...data.bytes);
        else { stop(); ok({ status: data, stdout, stderr }); }
      };
      worker.postMessage({
        language: 'neko', code: new TextEncoder().encode(code), input: Uint8Array.from(input),
        options, programArguments: args, timeout: 10,
      });
    }), { code, options, args, input });
    assert.equal(result.status.type, 'done', JSON.stringify(result.status));
    return { ...result, out: Buffer.from(result.stdout).toString(), err: Buffer.from(result.stderr).toString() };
  }
  const success = async (label, code, expected, config) => {
    const result = await execute(code, config);
    assert.equal(result.status.code, 0, result.err);
    assert.deepEqual(result.status.truncated, [false, false]);
    assert.equal(result.out, expected);
    assert.equal(result.err, '');
    console.log(`PASS ${label}`);
  };
  await success('catalog fixture', language.hello_world.code, language.hello_world.output);
  await success('compiler flags and argument boundaries', '$print($loader.args);', 'Compiling /ATO/code\n[abc,,白]',
    { options: ['-v'], args: ['abc', '', '白'] });
  const noModule = 'Uncaught exception - load.c(181) : Module not found : /ATO/code\n';
  const syntax = await execute('if (@');
  assert.equal(syntax.status.code, 1);
  assert.equal(syntax.out, '');
  assert.equal(syntax.err, '/ATO/code(1): Unclosed (\n' + noModule);
  console.log('PASS compiler failure still launches VM');
  const help = await execute('$print("not run");', { options: ['--help'] });
  assert.equal(help.status.code, 1);
  assert.match(help.out, /^Neko Compiler v2\.4\.0 /);
  assert.equal(help.err, noModule);
  console.log('PASS compiler help');
  const binary = [0, 255, 13, 10, 128, 65];
  const data = await execute('var f=$loader.loadprim("std@file_stdin",0)(); var r=$loader.loadprim("std@file_read",4); var b=$smake(6); $print($ssub(b,0,r(f,b,0,6)));', { input: binary });
  assert.equal(data.status.code, 0, data.err);
  assert.deepEqual(data.stdout, binary);
  console.log('PASS binary stdin/stdout');
  await success('sustained allocating program', 'var i=0; var s=""; while(i<10000) {s=s+"x"; i+=1;}; $print($ssize(s));', '10000');
  await success('retains live roots across forced collections', 'var gc=$loader.loadprim("std@run_gc",1); var x=$array("foo","bar"); var i=0; while(i<100) {gc(true); i+=1;}; $print(x,i);', '[foo,bar]100');
  const failure = await execute('$throw("banana");');
  assert.equal(failure.status.code, 1);
  assert.equal(failure.err, 'Called from /ATO/code line 1\nUncaught exception - banana\n');
  const exit = await execute('$loader.loadprim("std@sys_exit",1)(42);');
  assert.equal(exit.status.code, 42);
  assert.equal(exit.err, '');
  console.log('PASS uncaught exception and explicit exit');
  const cap = await execute('var err=$loader.loadprim("std@file_stderr",0)(); var write=$loader.loadprim("std@file_write",4); var out=$smake(8192); var i=0; while(i<20) { $print(out); write(err,out,0,8192); i+=1; }');
  assert.equal(cap.status.code, 0);
  assert.deepEqual(cap.status.truncated, [true, true]);
  assert.equal(cap.stdout.length, 128 * 1024);
  assert.equal(cap.stderr.length, 128 * 1024);
  assert.ok(cap.stdout.every(byte => byte === 0));
  assert.ok(cap.stderr.every(byte => byte === 0));
  console.log('PASS independent output caps');
  const process = await execute('$loader.loadprim("std@sys_command",1)("printf oops");');
  assert.equal(process.status.code, 1);
  assert.match(process.err, /Primitive not found : std@sys_command\(1\)/);
  console.log('PASS no underlying subprocess primitive');
  await success('write to run-local cwd', '$loader.loadprim("std@file_open",2)("marker","wb"); $print($loader.loadprim("std@sys_exists",1)("/ATO/context/marker"));', 'true');
  await success('fresh worker filesystem', '$print($loader.loadprim("std@sys_exists",1)("marker"));', 'false');
} finally {
  await browser.close();
  server.close();
}
