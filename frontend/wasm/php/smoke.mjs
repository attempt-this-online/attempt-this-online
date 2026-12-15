// ATO_TEST_URL is the static site root containing wasm/php.js and wasm/assets/php/.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright-core';

const base = new URL(process.env.ATO_TEST_URL || 'http://127.0.0.1:8000/');
if (!base.pathname.endsWith('/')) base.pathname += '/';
const catalog = JSON.parse(await readFile(new URL('../../../languages.json', import.meta.url), 'utf8'));
const chrome = process.env.ATO_TEST_CDP
  ? await chromium.connectOverCDP(process.env.ATO_TEST_CDP)
  : await chromium.launch({ executablePath: process.env.ATO_CHROMIUM, chromiumSandbox: true });
try {
  const context = await chrome.newContext();
  const page = await context.newPage();
  const external = [];
  page.on('request', request => {
    if (!request.url().startsWith(base.href)) external.push(request.url());
  });
  page.on('websocket', socket => external.push(socket.url()));
  await context.route('**/*', route => route.request().url().startsWith(base.href)
    ? route.continue() : route.abort());
  await page.goto(base.href);
  function execute(code, input = [], options = [], programArguments = []) {
    return page.evaluate(({ workerURL, code, input, options, programArguments }) => new Promise((resolve, reject) => {
      const worker = new Worker(workerURL);
      const timer = setTimeout(() => { worker.terminate(); reject(Error('PHP timed out')); }, 25_000);
      const stdout = [], stderr = [];
      function finish() { clearTimeout(timer); worker.terminate(); }
      worker.onerror = event => { finish(); reject(Error(event.message)); };
      worker.onmessage = ({ data }) => {
        switch (data.type) {
          case 'stdout': stdout.push(...data.bytes); break;
          case 'stderr': stderr.push(...data.bytes); break;
          case 'error': finish(); reject(Error(data.message)); break;
          case 'done': finish(); resolve({ code: data.code, truncated: data.truncated, stdout, stderr }); break;
          default: finish(); reject(Error('Unexpected message'));
        }
      };
      worker.postMessage({language: 'php', code: new TextEncoder().encode(code), input: Uint8Array.from(input),
                          options, programArguments, timeout: 25});
    }), { workerURL: new URL('wasm/php.js', base).href, code, input, options, programArguments });
  }
  const text = bytes => Buffer.from(bytes).toString();
  const fixture = catalog.php.hello_world;
  const hello = await execute(fixture.code);
  assert.equal(hello.code, 0, text(hello.stderr));
  assert.equal(text(hello.stdout), fixture.output);
  assert.deepEqual(hello.stderr, []);
  const version = await execute('', [], ['-v']);
  assert.equal(version.code, 0);
  assert.match(text(version.stdout), /^PHP 8\.5\.13 \(cli\)/);
  const direct = await execute('', [], ['-r', 'echo json_encode($argv);'], ['arg']);
  assert.equal(direct.code, 0, text(direct.stderr));
  assert.deepEqual(JSON.parse(text(direct.stdout)), ['Standard input code', '/ATO/code', 'arg']);
  const syntax = await execute('<?php echo ;', [], ['-l']);
  assert.equal(syntax.code, 255);
  assert.match(text(syntax.stdout) + text(syntax.stderr), /Parse error|syntax error/i);
  const stdin = [0, 255, 13, 10];
  const io = await execute(`<?php
    if (getcwd() !== '/ATO/context' || ini_get('memory_limit') !== '30M') exit(2);
    file_put_contents('fresh', 'abc');
    if (file_get_contents('fresh') !== 'abc') exit(3);
    echo json_encode($argv), "\n";
    echo fread(STDIN, 20);
    rewind(STDIN);
    fwrite(STDERR, stream_get_contents(STDIN));
    exit(263);`, stdin, ['-d', 'memory_limit=30M'], ['', '--not-an-option', 'a b', 'é']);
  assert.equal(io.code, 7);
  assert.deepEqual(io.stdout, [...Buffer.from('["\\/ATO\\/code","","--not-an-option","a b","\\u00e9"]\n'), ...stdin]);
  assert.deepEqual(io.stderr, stdin);
  assert.deepEqual(io.truncated, [false, false]);
  const fresh = await execute("<?php exit(file_exists('fresh') ? 3 : 0);");
  assert.equal(fresh.code, 0);
  const streamCap = await execute("<?php fwrite(STDOUT, str_repeat('a', 150000)); fwrite(STDERR, str_repeat('b', 150000));");
  assert.equal(streamCap.code, 0);
  assert.equal(streamCap.stdout.length, 128 * 1024);
  assert.equal(streamCap.stderr.length, 128 * 1024);
  assert.ok(streamCap.stdout.every(byte => byte === 97));
  assert.ok(streamCap.stderr.every(byte => byte === 98));
  assert.deepEqual(streamCap.truncated, [true, true]);
  const denied = await execute("<?php exit(@stream_socket_client('tcp://127.0.0.1:8000') === false ? 0 : 4);");
  assert.equal(denied.code, 0);
  const noProcess = await execute("<?php $result = @shell_exec('echo spawned'); exit(($result === null || $result === false) ? 0 : 4);");
  assert.equal(noProcess.code, 0);
  const fibers = await execute(`<?php
    try { (new Fiber(fn() => exit(4)))->start(); }
    catch (FiberError $error) { echo $error->getMessage(); }`);
  assert.equal(fibers.code, 0, text(fibers.stderr));
  assert.match(text(fibers.stdout), /Fibers are unavailable/);
  const allocation = await execute(`<?php
    for ($i = 0; $i < 300; $i++) {
      $data = str_repeat('b', 5000000);
      if (strlen($data) !== 5000000) exit(4);
      unset($data);
    }`);
  assert.equal(allocation.code, 0, text(allocation.stderr));
  assert.deepEqual(allocation.stderr, []);
  assert.deepEqual(external, []);
  console.log('ok PHP catalog, version, flags, argv, byte stdio, seekable stdin, exit, fresh VFS, caps, no network');
  await context.close();
} finally {
  await chrome.close();
}
