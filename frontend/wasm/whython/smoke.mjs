// Run against a temporary static site containing wasm/whython.js and
// wasm/assets/whython/, with CHROME_CDP pointing at sandboxed Chromium.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { chromium } from 'playwright-core';

const catalog = JSON.parse(readFileSync(new URL('../../../languages.json', import.meta.url), 'utf8'));
const site = process.env.WHYTHON_TEST_SITE;
const cdp = process.env.CHROME_CDP;
assert(site && cdp, 'Set WHYTHON_TEST_SITE and CHROME_CDP');
const browser = await chromium.connectOverCDP(cdp);
const context = await browser.newContext();
const page = await context.newPage();

try {
  await page.goto(site);
  const run = request => page.evaluate(({ language, code, input, options, programArguments }) =>
    new Promise((resolve, reject) => {
      const worker = new Worker('/wasm/whython.js');
      const streams = { stdout: [], stderr: [] };
      const finish = (callback, value) => {
        clearTimeout(timer);
        worker.terminate();
        callback(value);
      };
      const timer = setTimeout(() => finish(reject, new Error('Worker timed out')), 15_000);
      worker.onerror = event => finish(reject, new Error(event.message));
      worker.onmessage = ({ data }) => {
        if (data.type in streams) {
          assertBytePayload(data.bytes);
          streams[data.type].push(data.bytes);
        } else if (data.type === 'done') {
          const bytes = name => streams[name].flatMap(chunk => Array.from(chunk));
          finish(resolve, { ...data, stdout: bytes('stdout'), stderr: bytes('stderr') });
        } else {
          finish(reject, new Error(data.message));
        }
      };
      function assertBytePayload(bytes) {
        if (!(bytes instanceof Uint8Array)) finish(reject, new TypeError('Expected Uint8Array'));
      }
      const encode = value => typeof value === 'string' ? new TextEncoder().encode(value) : Uint8Array.from(value);
      worker.postMessage({language, code: encode(code), input: encode(input), options, programArguments, timeout: 15});
    }), { input: '', options: [], programArguments: [], ...request });
  const text = array => Buffer.from(array).toString('utf8');
  const check = async (request, expected) => {
    const result = await run(request);
    assert.equal(text(result.stdout), expected.stdout, `Guest exit ${result.code}: ${text(result.stderr)}`);
    assert.equal(result.code, expected.code);
    assert.deepEqual(result.truncated, [false, false]);
    if (expected.stderr instanceof RegExp) assert.match(text(result.stderr), expected.stderr);
    else assert.equal(text(result.stderr), expected.stderr ?? '');
  };

  const why = catalog.whython.hello_world;
  await check({ language: 'whython', code: why.code }, { stdout: why.output, code: 0 });
  await check({ language: 'whython', code: 'print(1 / 0 ? "fallback", 42 ? "unused")' },
    { stdout: 'fallback 42\n', code: 0 });
  // The unmodified catalog code terminates by dividing by zero, and the
  // original runner does not inject the interpreter's quiet option.
  const except = catalog.exceptionally.hello_world;
  await check({ language: 'exceptionally', code: except.code },
    { stdout: except.output, code: 1, stderr: /ZeroDivisionError: division by zero/ });
  await check({ language: 'exceptionally', code: 'G}aPa/', input: 'from stdin\n', options: ['-q'] },
    { stdout: 'from stdin\n', code: 0 });
  await check({ language: 'exceptionally', code: '', options: ['-V'] },
    { stdout: 'Exceptionally 0.5.0\n', code: 0 });
  const binary = await run({ language: 'whython', input: [255, 0, 10], programArguments: ['', '🐍'], code: `
import os, sys, sysconfig
assert sysconfig.get_config_var('MACHDEP') == 'emscripten'
assert all(not hasattr(os, name) for name in ['fork', 'execv', 'system', 'posix_spawn'])
assert os.getcwd() == '/ATO/context'
assert os.listdir() == []
assert sys.argv == ['/ATO/code', '', '🐍']
assert open('/ATO/arguments', 'rb').read() == '\\0🐍\\0'.encode()
assert sys.stdin.seekable()
sys.stdout.buffer.write(sys.stdin.buffer.read())
sys.stderr.buffer.write(bytes([255, 10]))
sys.exit(259)
` });
  assert.deepEqual(binary, { type: 'done', code: 3, stdout: [255, 0, 10], stderr: [255, 10], truncated: [false, false] });
  await check({ language: 'whython', code: 'unused', options: ['-c', 'import sys; print(sys.argv)'] },
    { stdout: `['-c', '/ATO/code']\n`, code: 0 });
  const capped = await run({ language: 'whython', code: `import sys
sys.stdout.buffer.write(b'x' * 131073)
sys.stderr.buffer.write(b'y' * 131073)
` });
  assert.equal(capped.code, 0);
  assert.deepEqual(capped.truncated, [true, true]);
  assert.equal(capped.stdout.length, 128 * 1024);
  assert.equal(capped.stderr.length, 128 * 1024);
  console.log('Whython and Exceptionally: catalog fixtures, fork operator, original argv, bytes, exits and limits passed');
} finally {
  await context.close();
  await browser.close();
}
