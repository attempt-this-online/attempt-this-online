// Serve a static root with aheui.js and assets/{aheui,pyodide-0.27.7}/.
// ATO_TEST_URL=http://127.0.0.1:8000 ATO_TEST_CDP=... [RPAHEUI_ELF=/path/to/rpaheui] node frontend/wasm/aheui/smoke.mjs
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright-core';

const base = new URL(process.env.ATO_TEST_URL || 'http://127.0.0.1:8000/');
if (!base.pathname.endsWith('/')) base.pathname += '/';
const native = process.env.RPAHEUI_ELF && resolve(process.env.RPAHEUI_ELF);
if (native) {
  assert.equal(createHash('sha256').update(readFileSync(native)).digest('hex'),
    '48fc629833a3d91079d959056ebcc70beb7e96cd693afe721a00a9daee3d1919');
}
const fixture = JSON.parse(readFileSync(new URL('../../../languages.json', import.meta.url))).aheui_rpaheui.hello_world;
const limit = 128 * 1024;
const utf8 = value => Array.from(Buffer.from(value));
const result = (stdout = '', stderr = '', code = 0, truncated = [false, false]) => ({
  stdout: utf8(stdout), stderr: utf8(stderr), code, truncated,
});
const asm = ['-Sasm', '-O0', '--no-c'];
const wrap = 'PUSH 9223372036854775807\nPUSH 2\nADD\nPOPNUM\nHALT\n';
const cases = [
  { name: 'catalog hello', code: fixture.code, expected: result(fixture.output) },
  { name: 'catalog hello -O0', code: fixture.code, options: ['-O0'], expected: result(fixture.output) },
  { name: 'catalog hello -O1', code: fixture.code, options: ['-O1'], expected: result(fixture.output) },
  { name: 'UTF-8 raw stdin', code: '밯맣밯맣희', input: Buffer.from([0, ...utf8('🌙')]), expected: result('\0🌙') },
  { name: 'character EOF', code: '밯맣희', expected: result('�', '[Warning] Undefined behavior: unicode -1 out of range\n') },
  { name: 'invalid UTF-8 bytes', code: '밯맣희', input: Buffer.from([0xff, 0x80]), expected: result('�', '[Warning] Undefined behavior: unicode -1 out of range\n') },
  { name: 'surrogate UTF-8', code: '밯맣희', input: Buffer.from([0xed, 0xa0, 0x80]), expected: result([0xed, 0xa0, 0x80]) },
  { name: 'wrapped numeric stdin', code: '방망희', input: Buffer.from('9223372036854775808 '), expected: result('-9223372036854775808') },
  { name: 'wrapped arithmetic', code: wrap, options: asm, expected: result('-9223372036854775807') },
  { name: 'wrapped constant folding', code: wrap, options: ['-Sasm', '-O2'], expected: result('-9223372036854775807') },
  { name: 'machine quotient overflow', code: 'PUSHNUM\nPUSH -1\nDIV\nPOPNUM\nHALT\n', options: asm, input: Buffer.from('-9223372036854775808'), expected: result('', '', 136) },
  { name: 'machine zero divisor', code: 'PUSH 9\nPUSH 0\nMOD\nPOPNUM\nHALT\n', options: asm, expected: result('', '', 136) },
  { name: 'argv source/optimization order', code: 'PUSH -1\nHALT\n', options: ['-S'], args: ['asm', '-O0'], expected: result('', '', 255) },
  { name: 'negative floor division', code: 'PUSH -7\nPUSH 2\nDIV\nPOPNUM\nHALT\n', options: asm, expected: result('-4') },
  { name: 'bytecode target', code: '밯맣희', options: ['-Tbytecode', '-o-'], expected: result([0, 0, 0, 22, 0, 0, 0, 20, 0, 0, 0, 18, 255, 255, 255, 255]) },
  { name: 'auto bytecode source', code: Buffer.from([0, 0, 0, 22, 0, 0, 0, 20, 0, 0, 0, 18, 255, 255, 255, 255]), input: Buffer.from('A'), expected: result('A') },
  { name: 'assembly target', code: '희', options: ['-Tasm', '-o-'], expected: result('        HALT      \n') },
  { name: 'version/exception status', code: '희', options: ['--version'], expected: result('', '\nRpAheui: SystemExit\n', 134), nativeTrace: true },
  { name: 'invalid positional status', code: '희', args: [''], expected: result('', 'aheui: error: no input files\nRpAheui: SystemExit\n', 134), nativeTrace: true },
  { name: 'stdout cap', code: 'PUSH 131080\nL: DUP\nBRZ E\nPUSH 65\nPOPCHAR\nPUSH 1\nSUB\nJMP L\nE: HALT\n',
    options: asm, expected: result('A'.repeat(limit), '', 0, [true, false]) },
  { name: 'stderr cap', code: 'PUSH 131080\nL: DUP\nBRZ E\nPUSH -1\nPOPCHAR\nPUSH 1\nSUB\nJMP L\nE: HALT\n',
    options: asm, expected: result(Buffer.from('�'.repeat(131080)).subarray(0, limit),
      '[Warning] Undefined behavior: unicode -1 out of range\n'.repeat(2500).slice(0, limit), 0, [true, true]) },
];

const cdp = process.env.ATO_TEST_CDP;
const browser = cdp ? await chromium.connectOverCDP(cdp)
  : await chromium.launch({ executablePath: process.env.ATO_CHROMIUM, chromiumSandbox: true });
const work = mkdtempSync(join(tmpdir(), 'ato-aheui-test-'));
try {
  const context = await browser.newContext();
  const page = await context.newPage();
  const external = [];
  context.on('request', request => {
    if (new URL(request.url()).origin !== base.origin || request.url().includes('/api/')) external.push(request.url());
  });
  await page.goto(base.href);
  for (const test of cases) {
    const { name, code, input, options = [], args = [], expected, nativeTrace } = test;
    if (native) {
      const path = join(work, 'code');
      writeFileSync(path, code);
      const run = spawnSync(native, [path, ...options, ...args], { cwd: work, input, timeout: 5000, maxBuffer: 8 * 1024 * 1024 });
      assert.ifError(run.error);
      const status = run.status ?? ({ SIGABRT: 134, SIGFPE: 136 }[run.signal]);
      const err = nativeTrace ? Buffer.from(run.stderr.toString().replace(/RPython traceback:[\s\S]*Fatal RPython error: SystemExit\n/, 'RpAheui: SystemExit\n')) : run.stderr;
      assert.deepEqual(result(run.stdout.subarray(0, limit), err.subarray(0, limit), status,
        [run.stdout.length > limit, err.length > limit]), expected, `${name}: native`);
    }
    const actual = await page.evaluate(({ url, code, input, options, args }) => new Promise((resolve, reject) => {
      const worker = new Worker(url);
      const timeout = setTimeout(() => { finish(); reject(Error('Worker timeout')); }, 25000);
      const stdout = [], stderr = [];
      function finish() { clearTimeout(timeout); worker.terminate(); }
      worker.onerror = event => { finish(); reject(Error(event.message)); };
      worker.onmessage = ({ data }) => {
        switch (data.type) {
          case 'stdout': stdout.push(...data.bytes); break;
          case 'stderr': stderr.push(...data.bytes); break;
          case 'done': finish(); resolve({ code: data.code, stdout, stderr, truncated: data.truncated }); break;
          case 'error': finish(); reject(Error(data.message)); break;
          default: finish(); reject(Error('Unknown worker response type'));
        }
      };
      worker.postMessage({ language: 'aheui_rpaheui', code: Uint8Array.from(code), input: Uint8Array.from(input),
        options, programArguments: args, timeout: 25 });
    }), { code: utf8(code), input: input ? utf8(input) : [], options, args, url: new URL('aheui.js', base).href });
    assert.deepEqual(actual, expected, `${name}: browser`);
    console.log(`ok ${name}${native ? ' (native + browser)' : ''}`);
  }
  assert.deepEqual(external, [], 'worker made external or server execution requests');
} finally {
  await browser.close();
  rmSync(work, { recursive: true, force: true });
}
