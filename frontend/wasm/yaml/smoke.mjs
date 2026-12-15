// Serve the staged frontend, then run with ATO_TEST_URL and ATO_TEST_CDP.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright-core';

const base = new URL(process.env.ATO_TEST_URL || 'http://127.0.0.1:8000/');
if (!base.pathname.endsWith('/')) base.pathname += '/';
const catalog = JSON.parse(await readFile(new URL('../../../languages.json', import.meta.url), 'utf8'));
const browser = process.env.ATO_TEST_CDP
  ? await chromium.connectOverCDP(process.env.ATO_TEST_CDP)
  : await chromium.launch({ executablePath: process.env.ATO_CHROMIUM, chromiumSandbox: true });
try {
  const context = await browser.newContext();
  const page = await context.newPage();
  const escaped = [];
  context.on('request', request => {
    const url = new URL(request.url());
    if (url.origin !== base.origin || url.pathname.includes('/api/')) escaped.push(request.url());
  });
  await page.goto(base.href);
  async function check(fixture, { stdout, stderr = '', code = 0, truncated = [false, false] }) {
    const result = await page.evaluate(({ url, fixture }) => new Promise((resolve, reject) => {
      const worker = new Worker(url);
      const buffers = { stdout: [], stderr: [] };
      const timer = setTimeout(() => finish('yq Worker timed out'), 25_000);
      const finish = (error, data) => {
        worker.terminate();
        clearTimeout(timer);
        if (error) reject(Error(error));
        else resolve(data);
      };
      worker.onerror = event => finish(event.message || 'yq Worker failed');
      worker.onmessage = ({ data }) => {
        if (data.type in buffers) {
          buffers[data.type].push(...data.bytes);
        } else if (data.type === 'done') {
          for (const [stream, bytes] of Object.entries(buffers)) {
            data[stream] = new TextDecoder().decode(Uint8Array.from(bytes));
          }
          finish(null, data);
        } else {
          finish(data.message || `Unexpected Worker message: ${data.type}`);
        }
      };
      const text = new TextEncoder();
      worker.postMessage({
        language: 'yq', code: text.encode(fixture.code || ''), input: text.encode(fixture.input || ''),
        options: fixture.options || [], programArguments: fixture.arguments || [], timeout: 25,
      });
    }), { url: new URL('wasm/yaml.js', base).href, fixture });
    assert.equal(result.code, code, result.stderr);
    if (stdout instanceof RegExp) assert.match(result.stdout, stdout);
    else assert.equal(result.stdout, stdout);
    if (stderr instanceof RegExp) assert.match(result.stderr, stderr);
    else assert.equal(result.stderr, stderr);
    assert.deepEqual(result.truncated, truncated);
  }
  const cases = [];
  const add = (...args) => cases.push(args);
  add(catalog.yq.hello_world, { stdout: catalog.yq.hello_world.output });
  add({ code: '.items | map(.price * 2)', input: 'items:\n  - price: 2\n  - price: 4\n', options: ['-y'] }, { stdout: '- 4\n- 8\n' });
  add({ code: '.x + $suffix', input: 'x: á\n---\nx: β\n', options: ['--raw-output0', '--arg', 'suffix', '!'] }, { stdout: 'á!\0β!\0' });
  add({ code: '.x', input: 'x: 3\n', arguments: ['/ATO/input'] }, { stdout: '3\n' });
  add({ code: '$x', input: 'a\nb\n', options: ['-nr', '--rawfile', 'x', '/ATO/input'] }, { stdout: 'a\nb\n\n' });
  add({ code: 'false', input: 'x: 2\n', options: ['-e'] }, { stdout: 'false\n', code: 1 });
  add({ code: 'error("broken")', input: 'x: 2\n' }, { stdout: '', stderr: /jq: error .*broken\n$/, code: 5 });
  add({ code: '.', input: 'x: [\n' }, { stdout: '', stderr: /Error reading YAML input \(<stdin>\): ParserError/, code: 1 });
  add({ options: ['--version'] }, { stdout: 'yq 4.4.5\njq-1.8.1\n' });
  add({ options: ['--help'] }, { stdout: /usage: yq [\s\S]+jq - commandline JSON processor/ });
  add({ code: '("a" * 140000 | stderr) | "b" * 140000', options: ['-nr'] },
    { stdout: 'b'.repeat(131072), stderr: 'a'.repeat(131072), truncated: [true, true] });
  add({ code: '"x" * (9 * 1024 * 1024)', options: ['-ny'] },
    { stdout: '', stderr: /jq output exceeds the 8 MiB browser conversion limit/, code: 1 });
  add({ code: '.x += 1', input: '---\nx: 1\n---\n# body\n', options: ['-y', '-F'] }, { stdout: '---\nx: 2\n---\n# body\n' });
  add({ code: '.', input: 'value: !custom "tagged"\n', options: ['-Y'] }, { stdout: 'value: !custom "tagged"\n' });
  for (let i = 0; i < cases.length; i += 3) {
    await Promise.all(cases.slice(i, i + 3).map(args => check(...args)));
  }
  assert.deepEqual(escaped, [], 'No code execution endpoint or third-party assets');
  console.log(`ok yq: ${cases.length} focused worker cases`);
  await context.close();
} finally {
  await browser.close();
}
