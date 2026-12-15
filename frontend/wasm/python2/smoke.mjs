// Serves the built assets over HTTP; see README.md for the test invocation.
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
  page.on('request', request => {
    const url = new URL(request.url());
    if (url.origin !== base.origin || url.pathname.includes('/api/')) escaped.push(request.url());
  });
  await page.goto(base.href);
  async function run(code, { input = [], options = [], args = [] } = {}) {
    return await page.evaluate(({ url, code, input, options, args }) => new Promise((resolve, reject) => {
      const worker = new Worker(url);
      let stdout = [], stderr = [];
      function finish() { clearTimeout(timer); worker.terminate(); }
      const timer = setTimeout(() => { finish(); reject(Error('Worker timed out')); }, 20000);
      worker.onerror = event => { finish(); reject(Error(event.message)); };
      worker.onmessage = ({ data }) => {
        switch (data.type) {
          case 'stdout': stdout.push(...data.bytes); break;
          case 'stderr': stderr.push(...data.bytes); break;
          case 'done': finish(); resolve({ ...data, stdout, stderr }); break;
          case 'error': finish(); reject(Error(data.message)); break;
          default: finish(); reject(Error('Unexpected message'));
        }
      };
      worker.postMessage({
        language: 'python2', code: new TextEncoder().encode(code), input: Uint8Array.from(input),
        options, programArguments: args, timeout: 20,
      });
    }), { url: new URL('wasm/python2.js', base).href, code, input, options, args });
  }
  const text = bytes => Buffer.from(bytes).toString('utf8');
  const original = catalog.python2.hello_world;
  const hello = await run(original.code);
  assert.equal(hello.code, 0, text(hello.stderr));
  assert.equal(text(hello.stdout), original.output);
  assert.deepEqual(hello.stderr, []);

  const bytes = await run(`import os, sys
assert sys.version_info[:3] == (2, 7, 18)
assert sys.platform == 'emscripten' and sys.maxunicode == 0x10ffff
assert 7 / 2 == 3 and repr(1L) == '1L'
assert os.getcwd() == '/ATO/context'
assert sys.argv == ['/ATO/code', '', '\\xc3\\xa9', '-c']
assert open('/ATO/options', 'rb').read() == '-u\\0'
assert open('/ATO/arguments', 'rb').read() == '\\0\\xc3\\xa9\\0-c\\0'
assert sys.stdin.read(1) == '\\x80'
sys.stdin.seek(0)
d = sys.stdin.read()
assert d == open('/ATO/input', 'rb').read()
sys.stdout.write(d)
sys.stderr.write(d[::-1])
sys.exit(259)
`, { input: [128, 0, 255, 13, 10], options: ['-u'], args: ['', 'é', '-c'] });
  assert.equal(bytes.code, 3, text(bytes.stderr));
  assert.deepEqual(bytes.stdout, [128, 0, 255, 13, 10]);
  assert.deepEqual(bytes.stderr, [10, 13, 255, 0, 128]);

  const cli = await run('assert False', { options: ['-c', 'import sys; print repr(sys.argv)'], args: ['arg'] });
  assert.equal(cli.code, 0, text(cli.stderr));
  assert.equal(text(cli.stdout), "['-c', '/ATO/code', 'arg']\n");
  const module = await run('{"a":1}', { options: ['-m', 'json.tool'] });
  assert.equal(module.code, 0, text(module.stderr));
  assert.equal(text(module.stdout), '{\n    "a": 1\n}\n');
  const badOption = await run('print "not executed"', { options: ['--bogus'] });
  assert.equal(badOption.code, 2);
  assert.match(text(badOption.stderr), /Unknown option/);
  const syntax = await run('print )\n');
  assert.equal(syntax.code, 1);
  assert.match(text(syntax.stderr), /File "\/ATO\/code", line 1[\s\S]*SyntaxError/);

  const stdlib = await run(`import collections, gzip, hashlib, io, itertools, json, os, re, sys, unicodedata, zlib
assert not hasattr(os, 'fork') and not hasattr(os, 'system')
assert 'thread' not in sys.builtin_module_names and '_socket' not in sys.builtin_module_names
b = io.BytesIO()
f = gzip.GzipFile(fileobj=b, mode='wb')
f.write('hello')
f.close()
assert gzip.GzipFile(fileobj=io.BytesIO(b.getvalue())).read() == 'hello'
assert hashlib.sha256('abc').hexdigest() == 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'
assert re.match(r'\\w+', 'cat dog').group() == 'cat'
assert unicodedata.name(u'\\u00e9') == 'LATIN SMALL LETTER E WITH ACUTE'
assert len(os.urandom(8)) == 8
assert os.getpid() > 0
open('test-file', 'w').write('VFS')
print json.dumps(collections.Counter(itertools.chain('ab', 'abac')), sort_keys=True)
`);
  assert.equal(stdlib.code, 0, text(stdlib.stderr));
  assert.equal(text(stdlib.stdout), '{"a": 3, "b": 2, "c": 1}\n');
  const limits = await run(`import os, sys
assert not os.path.exists('test-file')
sys.stdout.write('x' * 131073)
sys.stderr.write('y' * 131073)
`);
  assert.equal(limits.code, 0, text(limits.stderr.slice(0, 300)));
  assert.deepEqual(limits.truncated, [true, true]);
  assert.equal(limits.stdout.length, 128 * 1024);
  assert.equal(limits.stderr.length, 128 * 1024);
  assert.ok(limits.stdout.every(byte => byte === 120));
  assert.ok(limits.stderr.every(byte => byte === 121));
  assert.deepEqual(escaped, [], 'No code execution endpoint or third-party requests');
  console.log('ok Python 2 catalog hello, Python 2 semantics, binary I/O, argv/options/status, stdlib, VFS and caps');
} finally {
  await browser.close();
}
