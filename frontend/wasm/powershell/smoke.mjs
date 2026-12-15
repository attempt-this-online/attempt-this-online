// Serve the stager's output and the worker at ATO_TEST_URL; see README.md.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright-core';

const base = new URL(process.env.ATO_TEST_URL || 'http://127.0.0.1:8000/');
if (!base.pathname.endsWith('/')) base.pathname += '/';
const { powershell: { hello_world: hello } } = JSON.parse(await readFile(new URL('../../../languages.json', import.meta.url), 'utf8'));
const external = process.env.ATO_TEST_CDP;
const browser = external
  ? await chromium.connectOverCDP(external)
  : await chromium.launch({ executablePath: process.env.ATO_CHROMIUM, chromiumSandbox: true });
try {
  const context = await browser.newContext();
  const page = await context.newPage();
  const escaped = [];
  context.on('request', request => {
    const url = new URL(request.url());
    if (url.origin !== base.origin || (url.pathname !== base.pathname && !url.pathname.startsWith(base.pathname + 'wasm/'))) escaped.push(request.url());
  });
  await page.goto(base.href);
  const execute = spec => page.evaluate(({ spec, workerURL }) => new Promise((resolve, reject) => {
    const worker = new Worker(workerURL);
    const output = { stdout: [], stderr: [] };
    function finish() { clearTimeout(timer); worker.terminate(); }
    const timer = setTimeout(() => { finish(); reject(Error('Worker timed out')); }, 45_000);
    worker.onerror = event => { finish(); reject(Error(event.message)); };
    worker.onmessage = ({ data }) => {
      switch (data.type) {
        case 'stdout': case 'stderr': output[data.type].push(data.bytes); break;
        case 'error': finish(); reject(Error(data.message)); break;
        case 'done': {
          finish();
          for (const [type, chunks] of Object.entries(output)) {
            const decoder = new TextDecoder();
            output[type] = chunks.map(chunk => decoder.decode(chunk, { stream: true })).join('') + decoder.decode();
          }
          resolve({ code: data.code, truncated: data.truncated, ...output });
          break;
        }
        default: finish(); reject(Error('Unexpected message'));
      }
    };
    const encode = bytes => typeof bytes === 'string' ? new TextEncoder().encode(bytes) : Uint8Array.from(bytes);
    worker.postMessage({
      language: 'powershell', code: encode(spec.code), input: encode(spec.input ?? ''),
      options: spec.options ?? [], programArguments: spec.arguments ?? [], timeout: 25,
    });
  }), { spec, workerURL: new URL('wasm/powershell.js', base).href });
  const okay = stdout => ({ code: 0, stdout, stderr: '', truncated: [false, false] });
  assert.deepEqual(await execute(hello), okay(hello.output));
  assert.deepEqual(await execute({ code: '$PSVersionTable.PSVersion.ToString(); 1..5 | ? { $_ % 2 } | % { $_ * 7 }' }), okay('7.4.6\n7\n21\n35\n'));
  assert.deepEqual(await execute({ code: 'foreach ($a in $args) { "<$a>" }; foreach ($line in $input) { "[$line]" }',
    input: 'α\nβ\n', arguments: ['', 'あ', 'x y'], options: ['-NoProfile', '-NonInteractive'] }), okay('<>\n<あ>\n<x y>\n[α]\n[β]\n'));
  assert.deepEqual(await execute({ code: "'bye'; exit 263; 'unreachable'" }), { ...okay('bye\n'), code: 7 });
  const invalid = await execute({ code: "if (" });
  assert.equal(invalid.code, 1);
  assert.notEqual(invalid.stderr, '');
  const options = await execute({ ...hello, options: ['-Command'] });
  assert.equal(options.code, 64);
  assert.match(options.stderr, /Unsupported browser PowerShell flag/);
  const denied = await execute({ code: `
    & /bin/echo marker;
    Start-Process echo marker;
    Invoke-WebRequest '${base.origin}/api/powershell-smoke';
    [System.Net.Http.HttpClient]::new().GetStringAsync('${base.origin}/api/powershell-smoke');
    [System.Runtime.InteropServices.JavaScript.JSHost]::GlobalThis.GetPropertyAsJSObject('navigator');
    'still here'` });
  assert.equal(denied.stdout, 'still here\n');
  assert.match(denied.stderr, /not recognized/);
  assert.match(denied.stderr, /language mode|core types/);
  const limit = 128 * 1024;
  const large = await execute({ code: `'a' * ${limit + 1}; Write-Error ('b' * ${limit + 1})` });
  assert.deepEqual(large, { ...okay('a'.repeat(limit)), stderr: 'b'.repeat(limit), truncated: [true, true] });
  assert.deepEqual(escaped, []);
  await context.close();
  console.log('ok powershell: original fixture, genuine pipeline, stdin/argv/status, errors, 128 KiB caps, host/network denial');
} finally {
  await browser.close();
}
