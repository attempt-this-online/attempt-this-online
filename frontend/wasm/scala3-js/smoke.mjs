// ATO protocol smoke against a private staged tree, including nonempty BASE_PATH.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright-core';
const base = new URL(process.env.ATO_TEST_URL);
assert.equal(base.hostname, '127.0.0.1');
const browser = await chromium.connectOverCDP(process.env.ATO_TEST_CDP);
const read = file => readFile(new URL(file, import.meta.url), 'utf8');
const catalog = JSON.parse(await read('../../../languages.json')).scala3.hello_world;
const typed = `@main def greet(first: String, rest: String*): Unit =
  val input = scala.io.StdIn.readLine()
  println(first + "|" + rest.mkString(",") + "|" + input)
  System.err.println("fixture stderr")`;
const cases = {
  hello: { code: catalog.code, stdout: catalog.output, stderr: '' },
  typed: { code: typed, input: 'λ line\n', args: ['snow ☃', '', 'two words'], stdout: 'snow ☃|,two words|λ line\n', stderr: 'fixture stderr\n' },
  diagnostics: { code: '@main def check(): Unit =\n  val n: Int = "text"\n  print(n)', stdout: '', diagnostic: /\[E007\] Type Mismatch Error:.*Main.scala:2:15/ },
  cap: { code: '@main def check(): Unit =\n  var i = 0\n  while i <= 131072 do\n    System.out.write(255)\n    System.err.write(128)\n    i += 1', stdout: Buffer.alloc(131072, 255), stderr: Buffer.alloc(131072, 128), truncated: [true, true] },
  options: { code: catalog.code, options: ['-version'], error: /Compiler options are not supported/ },
};
try {
  for (const [mode, spec] of Object.entries(cases)) {
    const context = await browser.newContext({ serviceWorkers: 'block' });
    const escaped = [], failed = [];
    await context.route('**/*', route => {
      const url = route.request().url();
      if (url === base.href && route.request().resourceType() === 'document') {
        return route.fulfill({ contentType: 'text/html', body: '<!doctype html><meta charset=utf-8><title>Scala protocol smoke</title>' });
      }
      if (url.startsWith(base.href) || url.startsWith('data:text/javascript')) return route.continue();
      escaped.push(url); return route.abort();
    });
    context.on('requestfailed', req => failed.push(req.url().slice(0, 200)));
    let watchdog;
    try {
      const page = await context.newPage();
      await page.goto(base.href);
      const result = await Promise.race([page.evaluate(spec => new Promise(resolve => {
        const start = performance.now();
        const worker = new Worker(new URL('wasm/scala3-js.js', location.href));
        const stdout = [], stderr = [], terminal = [];
        let invalid = null, drain;
        const finish = () => {
          clearTimeout(timer); clearTimeout(drain); worker.terminate();
          resolve({ stdout, stderr, terminal, invalid, ms: performance.now() - start });
        };
        const timer = setTimeout(() => { invalid = 'timeout'; finish(); }, Math.max(0, 60000 - (performance.now() - start)));
        worker.onmessage = ({ data }) => {
          if (performance.now() - start >= 60000) { invalid = 'late terminal'; finish(); return; }
          if (data.type === 'done' || data.type === 'error') {
            terminal.push(data); drain ??= setTimeout(finish, 50); return;
          }
          if (terminal.length || !['stdout', 'stderr'].includes(data.type) || !(data.bytes instanceof Uint8Array)) {
            invalid = 'invalid worker message'; finish(); return;
          }
          const bytes = data.type === 'stdout' ? stdout : stderr;
          for (const byte of data.bytes) bytes.push(byte);
        };
        worker.onerror = event => { invalid = event.message; finish(); };
        const utf8 = new TextEncoder();
        worker.postMessage({ language: 'scala3', code: utf8.encode(spec.code), input: utf8.encode(spec.input || ''),
          programArguments: spec.args || [], options: spec.options || [], timeout: 60 });
      }), { code: spec.code, input: spec.input, args: spec.args, options: spec.options }),
      new Promise(resolve => { watchdog = setTimeout(() => resolve({ invalid: 'independent watchdog' }), 62500); })]);
      assert.deepEqual(escaped, []);
      assert.deepEqual(failed, []);
      assert.equal(result.invalid, null, JSON.stringify(result));
      assert.equal(result.terminal.length, 1);
      if (spec.error) {
        assert.equal(result.terminal[0].type, 'error');
        assert.match(result.terminal[0].message, spec.error);
      } else {
        assert.deepEqual(result.terminal[0], { type: 'done', code: spec.diagnostic ? 1 : 0, truncated: spec.truncated || [false, false] });
        assert.deepEqual(Buffer.from(result.stdout), Buffer.from(spec.stdout));
        if (spec.diagnostic) assert.match(Buffer.from(result.stderr).toString('utf8'), spec.diagnostic);
        else assert.deepEqual(Buffer.from(result.stderr), Buffer.from(spec.stderr));
      }
      console.log(`${mode}: pass (${Math.round(result.ms)} ms, ${result.stdout.length}/${result.stderr.length} bytes)`);
    } finally { clearTimeout(watchdog); await context.close(); }
  }
} finally { await browser.close(); }
