// Serve a directory containing index.html, wasm/webr.js and wasm/assets/webr/.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright-core';

const catalog = JSON.parse(await readFile(new URL('../../../languages.json', import.meta.url), 'utf8'));
const base = new URL(process.env.ATO_TEST_URL || 'http://127.0.0.1:8000/');
if (!base.pathname.endsWith('/')) base.pathname += '/';
const endpoint = process.env.ATO_TEST_CDP;
const browser = endpoint
  ? await chromium.connectOverCDP(endpoint)
  : await chromium.launch({ executablePath: process.env.ATO_CHROMIUM, chromiumSandbox: true });
try {
  const context = await browser.newContext({ serviceWorkers: 'block' });
  const requests = [];
  context.on('request', request => requests.push(request));
  const page = await context.newPage();
  await page.goto(base.href);
  async function run(code, { input = [], options = [], args = [] } = {}) {
    const response = await page.evaluate(({ url, code, input, options, args }) => new Promise((resolve, reject) => {
      const worker = new Worker(url);
      const stdout = [], stderr = [];
      function finish() { clearTimeout(timer); worker.terminate(); }
      const timer = setTimeout(() => { finish(); reject(new Error('R worker timed out')); }, 25_000);
      worker.onerror = event => { finish(); reject(new Error(event.message)); };
      worker.onmessage = ({ data }) => {
        switch (data.type) {
          case 'stdout': stdout.push(...data.bytes); return;
          case 'stderr': stderr.push(...data.bytes); return;
          case 'done': finish(); resolve({ ...data, stdout, stderr }); return;
          default: finish(); reject(new Error(data.message || `Unexpected message ${data.type}`));
        }
      };
      const encoder = new TextEncoder();
      worker.postMessage({ language: 'r', code: encoder.encode(code),
                           input: typeof input === 'string' ? encoder.encode(input) : Uint8Array.from(input),
                           options, programArguments: args, timeout: 25 });
    }), { url: new URL('wasm/webr.js', base).href, code, input, options, args });
    const text = bytes => Buffer.from(bytes).toString('utf8');
    return { ...response, out: text(response.stdout), err: text(response.stderr) };
  }
  const hello = await run(catalog.r.hello_world.code);
  assert.deepEqual([hello.code, hello.out, hello.err], [0, catalog.r.hello_world.output, '']);
  const cli = await run(`cat(paste0("[", commandArgs(TRUE), "]"), sep=""); cat(readLines(file("stdin")), sep="|");
    cat(getwd(), file=stderr()); quit(status=7)`, { input: 'line 1\nline 2\n', options: ['--vanilla'], args: ['ü', '', 'x y'] });
  assert.deepEqual([cli.code, cli.out, cli.err], [7, '[ü][][x y]line 1|line 2', '/ATO/context']);
  const expr = await run('stop("must not execute the script")', { options: ['-e', 'cat(commandArgs(TRUE),sep="|")'], args: ['tail'] });
  assert.deepEqual([expr.code, expr.out, expr.err], [0, '/ATO/code|tail', '']);
  const noPackages = await run('cat(loadedNamespaces(),sep="|")', { options: ['--default-packages=NULL'] });
  assert.deepEqual([noPackages.code, noPackages.out, noPackages.err], [0, 'base', '']);
  const binary = [0, 255, 1, 128, 10];
  const bytes = await run(`payload <- readBin(file("stdin","rb"),"raw",8);
    stopifnot(identical(payload, readBin("/ATO/input", "raw", 8)));
    out <- file("/dev/stdout", "wb", raw=TRUE); writeBin(payload,out); close(out);`, { input: binary });
  assert.deepEqual([bytes.code, bytes.stdout, bytes.err], [0, binary, '']);
  const stats = await run('library(parallel); cat(svd(diag(2))$d,unlist(mclapply(1:3,identity,mc.cores=1)))');
  assert.deepEqual([stats.code, stats.out, stats.err], [0, '1 1 1 2 3', '']);
  const failed = await run('stop("browser diagnostic")');
  assert.equal(failed.code, 1);
  assert.match(failed.err, /browser diagnostic/);
  const cap = await run('cat(strrep("x", 140000)); cat(strrep("y", 140001),file=stderr())');
  assert.deepEqual([cap.code, cap.stdout.length, cap.stderr.length, cap.truncated], [0, 131072, 131072, [true, true]]);
  const unavailable = await run(`cat(tryCatch(readLines("https://example.invalid/"),error=conditionMessage));
    cat(tryCatch(dyn.load("/ATO/code"),error=conditionMessage));
    cat(tryCatch(system("true"),error=conditionMessage))`);
  assert.equal(unavailable.code, 0);
  assert.match(unavailable.out, /Network and host JavaScript are unavailable/);
  assert.match(unavailable.out, /Only bundled R libraries can be loaded/);
  assert.match(unavailable.out, /unsupported under Emscripten/);
  const allowed = ['', 'wasm/webr.js', ...['R.js', 'R.wasm', 'parallel.bin.gz', 'libRblas.so', 'libRlapack.so']
    .map(name => `wasm/assets/webr/${name}`)].map(name => new URL(name, base).href);
  for (const request of requests) {
    assert.ok(allowed.includes(request.url()), `Unexpected network request ${request.url()}`);
    assert.equal((await request.allHeaders()).cookie, undefined);
  }
  await context.close();
  console.log('ok WebR catalog, Rscript argv, binary stdio, packages, diagnostics, caps, and cookie-free offline execution');
} finally { await browser.close(); }
