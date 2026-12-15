// Serve a static tree with the staged assets and Worker; no special headers are required.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from '../../node_modules/playwright-core/index.mjs';

const base = process.env.ATO_GUILE_URL;
const browser = process.env.ATO_GUILE_CDP
  ? await chromium.connectOverCDP(process.env.ATO_GUILE_CDP)
  : await chromium.launch({ executablePath: process.env.ATO_GUILE_CHROMIUM });
const page = await browser.newPage();
const languages = JSON.parse(await readFile(new URL('../../../languages.json', import.meta.url)));
const text = bytes => new TextDecoder().decode(Uint8Array.from(bytes));
const requests = [];
page.on('request', request => requests.push(request.url()));
const run = (code, options = [], args = [], input = [], timeout = 25000) => page.evaluate(
  ({ code, options, args, input, timeout }) => new Promise(resolve => {
    const worker = new Worker(new URL('wasm/guile.js', location.href));
    const streams = { stdout: [], stderr: [] };
    function finish(data) {
      clearTimeout(timer);
      worker.terminate();
      resolve({ ...data, ...streams });
    }
    const timer = setTimeout(() => finish({ type: 'timeout' }), timeout);
    worker.onmessage = ({ data }) => {
      if (data.bytes) streams[data.type].push(...data.bytes);
      else finish(data);
    };
    worker.onerror = event => finish({ type: 'error', message: event.message });
    worker.postMessage({ language: 'guile', code: new TextEncoder().encode(code),
      options, programArguments: args, input: Uint8Array.from(input), timeout: timeout / 1000 });
  }), { code, options, args, input, timeout });

function checkDone(result, code) {
  assert.equal(result.type, 'done', `${result.message || ''}\n${text(result.stderr)}`);
  assert.equal(result.code, code, text(result.stderr));
}

try {
  await page.goto(base);
  assert.equal(await page.evaluate(() => crossOriginIsolated), false);
  const { code, output } = languages.guile.hello_world;
  const result = await run(code);
  checkDone(result, 0);
  assert.equal(text(result.stdout), output);
  assert.equal(text(result.stderr), '');
  console.log('guile: original catalog fixture');

  const scheme = await run(`
    (use-modules (ice-9 match) (srfi srfi-1) (oop goops))
    (define-class <record> () (values #:init-keyword #:values #:getter values-of))
    (define-method (sum (r <record>)) (fold + 0 (values-of r)))
    (define-syntax-rule (untag x) (match x (('ok v) v)))
    (write (untag (list 'ok (sum (make <record> #:values (iota 1001))))))
    (newline)
    (write (expt 2 80))
    (newline)
    (write (catch 'example (lambda () (throw 'example 99)) (lambda (key x) (list key x))))
    (newline)
    (write (compile '(+ 1 2) #:from 'scheme #:to 'value))`);
  checkDone(scheme, 0);
  assert.equal(text(scheme.stderr), '');
  assert.equal(text(scheme.stdout), '500500\n1208925819614629174706176\n(example 99)\n3');
  console.log('guile: modules, GOOPS, macros, bignums, exceptions and bytecode compilation');

  const gc = await run(`
    (define keep (map (lambda (n) (cons n (* n n))) (iota 10000)))
    (do ((i 0 (+ i 1))) ((= i 12))
      (map vector (iota 10000))
      (gc))
    (write (assv 9999 keep))`);
  checkDone(gc, 0);
  assert.equal(text(gc.stderr), '');
  assert.equal(text(gc.stdout), '(9999 . 99980001)');
  console.log('guile: repeated collection retains live Scheme objects');

  const io = await run(`
    (use-modules (rnrs bytevectors) (rnrs io ports))
    (define (entry args)
      (unless (equal? args '("/ATO/code" "" "-q" "€")) (error "argv" args))
      (unless (string=? (getcwd) "/ATO/context") (error "cwd" (getcwd)))
      (let ((x (get-bytevector-all (current-input-port))))
        (unless (equal? x (call-with-input-file "/ATO/input" get-bytevector-all #:binary #t))
          (error "input" x))
        (put-bytevector (current-output-port) x)
        (put-u8 (current-error-port) 128))
      (call-with-output-file "transient" (lambda (p) (display "ok" p)))
      (quit 17))`, ['-e', 'entry'], ['', '-q', '€'], [255, 0, 10, 65]);
  checkDone(io, 17);
  assert.deepEqual(io.stdout, [255, 0, 10, 65]);
  assert.deepEqual(io.stderr, [128]);
  const clean = await run('(display (file-exists? "transient"))');
  checkDone(clean, 0);
  assert.equal(text(clean.stdout), '#f');
  console.log('guile: options/argv, CWD, binary stdio, exit status, fresh file system');

  const flood = await run(`
    (display (make-string (+ 1 (* 128 1024)) #\\x))
    (display (make-string (+ 1 (* 128 1024)) #\\y) (current-error-port))`);
  checkDone(flood, 0);
  assert.equal(flood.stdout.length, 128 * 1024);
  assert.equal(flood.stderr.length, 128 * 1024);
  assert.deepEqual(flood.truncated, [true, true]);
  const broken = await run('(error "intentional")');
  checkDone(broken, 1);
  assert.match(text(broken.stderr), /intentional/);
  const loop = await run('(let spin () (spin))', [], [], [], 2000);
  assert.equal(loop.type, 'timeout', text(loop.stderr));
  assert.ok(requests.every(url => new URL(url).origin === new URL(base).origin), requests.join('\n'));
  console.log('guile: failure diagnostics, per-stream caps, worker timeout, same-origin assets');
} finally {
  await browser.close();
}
