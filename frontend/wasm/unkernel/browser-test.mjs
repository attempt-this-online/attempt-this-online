// Run only against the private staged loopback server and a fresh sandboxed Chromium as albedo-test.
import { pathToFileURL } from 'node:url';
import { readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { outputLimit } from './request.mjs';

const { chromium } = await import(process.env.ATO_PLAYWRIGHT
  ? pathToFileURL(process.env.ATO_PLAYWRIGHT).href
  : new URL('../../node_modules/playwright-core/index.mjs', import.meta.url).href);

const [port, cdpPort, ...wanted] = process.argv.slice(2);
const origin = `http://127.0.0.1:${port}`;
const catalog = JSON.parse(await readFile(new URL('../../../languages.json', import.meta.url), 'utf8'));
const asBytes = value => Array.from(Buffer.from(value));
const plain = (language, code, rest = {}) => ({ language, code, input: [], options: [], programArguments: [], ...rest });
const hello = language => ({ request: plain(language, catalog[language].hello_world.code), code: 0, stdout: asBytes(catalog[language].hello_world.output), stderr: [] });
const payload = [0, 10, 255, 128, 65, 0];
const input = { input: payload, programArguments: ['', 'λ', 'a b'] };
const hash = value => createHash('sha256').update(Buffer.from(value)).digest('hex');
const cases = {
  'invalid-argv': { request: plain('node', '', { programArguments: [[255]] }), invalid: /Non-UTF-8/, duplicate: true },
  'node-parent-stop': {
    request: plain('node', String.raw`const fs=require('node:fs'); fs.writeSync(1,'ARMED\n'); const end=Date.now()+15000; while(Date.now()<end){} fs.writeSync(1,'FINISHED\n');`),
    stopOnOutput: 'ARMED\n',
  },
  'node-parent-timeout': { request: plain('node', '', { timeout: 1 }), expectTimeout: true },
  'node-catalog': hello('node'),
  'node-no-net': {
    request: plain('node', `const fs=require('node:fs'); if(fs.readdirSync('/sys/class/net').join()!=='lo')process.exit(119); console.log('loopback-only');`),
    code: 0, stdout: asBytes('loopback-only\n'), stderr: [],
  },
  'deno-catalog': hello('deno'),
  'sbcl-catalog': hello('sbcl'),
  'factor-catalog': hello('factor'),
  'factor-io': {
    request: plain('factor', String.raw`USING: byte-arrays command-line io io.encodings io.encodings.binary io.files kernel namespaces system ;
"ato-option" get-global "73" = [ ] [ 119 exit ] if
command-line get { "-ato-option=97" "" "λ" "a b" } = [ ] [ 118 exit ] if
[ 6 read ] binary swap with-decoded-input
 dup "/ATO/input" binary file-contents = [ ] [ 117 exit ] if
[ write flush ] binary swap with-encoded-output
[ binary [ B{ 65 0 255 128 10 } write flush ] with-encoded-output ] with-output>error
37 exit`, { input: payload, options: ['-ato-option=73'], programArguments: ['-ato-option=97', '', 'λ', 'a b'] }),
    code: 37, stdout: payload, stderr: [65, 0, 255, 128, 10],
  },
  'factor-diagnostic': {
    request: plain('factor', 'ATO-nonexistent-factor-word'), code: 1, stdout: [],
    diagnostic: /(?:No word named|Word not found|Unknown word)[\s\S]*ATO-nonexistent-factor-word/i,
  },
  'sbcl-io': {
    request: plain('sbcl', String.raw`(unless (and (boundp 'cl-user::*pre-eval*)
             (= (symbol-value 'cl-user::*pre-eval*) 73)
             (equal sb-ext:*posix-argv*
                    '("sbcl" "--eval" "(sb-ext:exit :code 97)" "" "λ" "a b")))
  (sb-ext:exit :code 119))
(let ((in (sb-sys:make-fd-stream 0 :input t :element-type '(unsigned-byte 8)))
      (out (sb-sys:make-fd-stream 1 :output t :element-type '(unsigned-byte 8)))
      (err (sb-sys:make-fd-stream 2 :output t :element-type '(unsigned-byte 8))))
  (let ((bytes (loop for byte = (read-byte in nil) while byte collect byte)))
    (with-open-file (file "/ATO/input" :element-type '(unsigned-byte 8))
      (unless (equal bytes (loop for byte = (read-byte file nil) while byte collect byte))
        (sb-ext:exit :code 118)))
    (dolist (byte bytes) (write-byte byte out)))
  (map nil (lambda (byte) (write-byte byte err)) #(65 0 255 128 10))
  (finish-output out)
  (finish-output err))
(sb-ext:exit :code 37)`, {
      input: payload,
      options: ['--noinform', '--eval', "(setf (symbol-value 'cl-user::*pre-eval*) 73)"],
      programArguments: ['--eval', '(sb-ext:exit :code 97)', '', 'λ', 'a b'],
    }),
    code: 37, stdout: payload, stderr: [65, 0, 255, 128, 10],
  },
  'sbcl-diagnostic': {
    request: plain('sbcl', '('), code: 1, stdout: [],
    diagnostic: /READ error during LOAD[\s\S]*end of file[\s\S]*\/ATO\/code/i,
  },
  'sbcl-invalid-argv': {
    request: plain('sbcl', '', { programArguments: [[255]] }), invalid: /Non-UTF-8/,
  },
  'node-io': {
    request: plain('node', `const fs=require('node:fs');
const args=process.argv.slice(2);
if(process.argv0!=='node'||process.argv[1]!=='/ATO/code'||process.cwd()!=='/ATO/context'||JSON.stringify(process.execArgv)!==JSON.stringify(['--no-warnings'])||JSON.stringify(args)!==JSON.stringify(['','λ','a b']))process.exit(119);
const b=fs.readFileSync(0); if(!fs.fstatSync(0).isFile()||!b.equals(fs.readFileSync('/ATO/input')))process.exit(118);
if(fs.existsSync('probe-marker'))process.exit(117);
fs.writeFileSync('probe-marker',b); fs.symlinkSync('probe-marker','probe-link');
if(!fs.readFileSync('probe-link').equals(b))process.exit(116);
fs.writeSync(1,b); fs.writeSync(2,Buffer.from([65,0,255,128,10])); process.exit(37);`, { ...input, options: ['--no-warnings'] }),
    code: 37, stdout: payload, stderr: [65, 0, 255, 128, 10],
  },
  'node-fresh': {
    request: plain('node', `const fs=require('node:fs'); if(fs.existsSync('probe-marker'))process.exit(117);
${catalog.node.hello_world.code}`),
    code: 0, stdout: asBytes(catalog.node.hello_world.output), stderr: [],
  },
  'node-caps': {
    request: plain('node', `const fs=require('node:fs');
function write(fd,n,b) { const data=Buffer.alloc(n,b); let off=0; while(off<data.length)off+=fs.writeSync(fd,data,off,data.length-off); }
write(1,${outputLimit+5},255);write(2,${outputLimit},128);process.exit(38);`),
    code: 38, stdout: new Uint8Array(outputLimit).fill(255), stderr: new Uint8Array(outputLimit).fill(128), truncated: [true, false],
  },
  'deno-ts-io': {
    request: plain('deno', `const args: string[] = Deno.args;
if(JSON.stringify(args)!==JSON.stringify(['','λ','a b'])||Deno.cwd()!=='/ATO/context'||Deno.env.get('DENO_DIR')!=='/ATO/deno')Deno.exit(119);
const b: Uint8Array = new Uint8Array(await new Response(Deno.stdin.readable).arrayBuffer());
if(b.length!==6||b.some((v,i)=>v!==Deno.readFileSync('/ATO/input')[i]))Deno.exit(118);
await Deno.stdout.write(b); await Deno.stderr.write(new Uint8Array([0,255,128,10])); Deno.exit(23);`, { ...input, options: ['--ext=ts'] }),
    code: 23, stdout: payload, stderr: [0, 255, 128, 10],
  },
  'deno-diagnostic': {
    request: plain('deno', 'const broken: =\n', { options: ['--ext=ts'] }), code: 1, stdout: [], diagnostic: /(?:SyntaxError|syntax error|Expression expected|Type expected)[\s\S]*\/ATO\/code|\/ATO\/code[\s\S]*(?:SyntaxError|syntax error|Expression expected|Type expected)/i,
  },
};
const names = wanted.length ? wanted : ['invalid-argv', 'node-catalog', 'node-io', 'node-no-net', 'deno-catalog', 'deno-ts-io', 'sbcl-catalog', 'factor-catalog'];
if (names.some(name => !Object.hasOwn(cases, name))) throw Error('Unknown fixture');
const browser = await chromium.connectOverCDP(`http://127.0.0.1:${cdpPort}`);
const context = await browser.newContext({ serviceWorkers: 'block' });
const results = [], blocked = [], requests = [], responses = [], errors = [], rendererProof = {};
let sampler;
try {
  await context.route('**/*', route => {
    const req = route.request();
    if (new URL(req.url()).origin === origin && new URL(req.url()).pathname.startsWith('/ato/') && ['GET', 'HEAD'].includes(req.method())) return route.continue();
    blocked.push(req.url()); return route.abort();
  });
  context.on('request', req => requests.push({ url: req.url(), method: req.method() }));
  context.on('response', r => responses.push({ url: r.url(), status: r.status(), length: r.headers()['content-length'] }));
  const page = await context.newPage();
  page.on('pageerror', e => errors.push(String(e)));
  page.on('console', e => { if (e.type() === 'error') errors.push(e.text().slice(0, 500)); });
  await page.goto(`${origin}/ato/`);
  if (!await page.evaluate(() => crossOriginIsolated)) throw Error('Expected cross-origin-isolated /ato page');
  const cdp = await browser.newBrowserCDPSession(); let sampling = false;
  async function sample() {
    if (sampling) return; sampling = true;
    try {
      for (const { id, type } of (await cdp.send('SystemInfo.getProcessInfo')).processInfo) {
        if (type !== 'renderer') continue;
        try {
          const status = await readFile(`/proc/${id}/status`, 'utf8');
          const cmd = await readFile(`/proc/${id}/cmdline`, 'utf8');
          const fields = Object.fromEntries(status.split('\n').filter(l => /^(Uid|Seccomp|Seccomp_filters|NoNewPrivs):/.test(l)).map(l => l.split(/:\s+/, 2)));
          rendererProof[id] = { fields, noSandbox: cmd.split('\0').includes('--no-sandbox') };
        } catch (e) { if (!['ENOENT', 'ESRCH'].includes(e.code)) throw e; }
      }
    } finally { sampling = false; }
  }
  const sandboxed = () => Object.values(rendererProof).some(x => /^997(?:\s+997){3}$/.test(x.fields.Uid) && x.fields.Seccomp === '2' && x.fields.NoNewPrivs === '1' && !x.noSandbox);
  await sample(); if (!sandboxed()) throw Error('No live albedo-test seccomp renderer receipt');
  sampler = setInterval(() => sample().catch(e => errors.push(String(e))), 500);
  for (const name of names) {
    const spec = cases[name]; const startRequest = requests.length;
    const got = await page.evaluate(({ request, duplicate, stopOnOutput }) => new Promise(resolve => {
      const worker = new Worker('/ato/wasm/unkernel.js'); // same classic Worker construction as runLocal()
      const start = performance.now(), stdout = [], stderr = [], terminals = [];
      let errored, held, malformed;
      const finish = (timeout, stopped = false) => {
        clearTimeout(timer); clearTimeout(held); worker.terminate();
        resolve({ stdout, stderr, terminals, timeout, stopped, elapsedMs: performance.now() - start, errored, malformed });
      };
      const timer = setTimeout(() => finish(true), (request.timeout ?? 60) * 1000);
      worker.onerror = e => { e.preventDefault(); errored = e.message; finish(false); };
      worker.onmessage = ({ data }) => {
        if (data.type === 'stdout' || data.type === 'stderr') {
          const sink = data.type === 'stdout' ? stdout : stderr;
          if (!(data.bytes instanceof Uint8Array) || sink.length + data.bytes.length > 131072 || terminals.length) {
            malformed = true; finish(false); return;
          }
          for (const b of data.bytes) sink.push(b);
          if (stopOnOutput && data.type === 'stdout' && new TextDecoder().decode(new Uint8Array(stdout)) === stopOnOutput) finish(false, true);
        } else if (['error', 'done'].includes(data.type)) {
          terminals.push(data); if (!held) held = setTimeout(() => finish(false), 80);
        } else { malformed = true; finish(false); }
      };
      const toArgs = values => values.map(v => Array.isArray(v) ? new Uint8Array(v) : v);
      const bytes = { ...request, code: new TextEncoder().encode(request.code), input: new Uint8Array(request.input), options: toArgs(request.options), programArguments: toArgs(request.programArguments) };
      worker.postMessage(bytes);
      if (duplicate) worker.postMessage(bytes);
    }), { request: spec.request, duplicate: spec.duplicate, stopOnOutput: spec.stopOnOutput });
    const [terminal] = got.terminals;
    const exact = (a,b) => a.length === b.length && hash(a) === hash(b);
    const pass = spec.expectTimeout ? got.timeout && !got.stopped && !got.terminals.length
      : spec.stopOnOutput ? got.stopped && !got.timeout && !got.terminals.length && Buffer.from(got.stdout).toString() === spec.stopOnOutput && !got.stderr.length
      : !got.timeout && !got.errored && !got.malformed && got.terminals.length === 1 && (spec.invalid
      ? terminal.type === 'error' && spec.invalid.test(terminal.message) && !got.stdout.length && !got.stderr.length && !requests.slice(startRequest).some(r => r.url.includes('/sdk/') || r.url.endsWith('/enabled.json') || r.url.endsWith('/debian.erofs'))
      : terminal.type === 'done' && terminal.code === spec.code && JSON.stringify(terminal.truncated) === JSON.stringify(spec.truncated || [false,false]) && exact(got.stdout,spec.stdout) && (spec.diagnostic ? spec.diagnostic.test(Buffer.from(got.stderr).toString()) : exact(got.stderr,spec.stderr)));
    const factorCase = name.startsWith('factor-');
    const record = { name, pass: pass && (!factorCase || (!blocked.length && !errors.length)), terminal, terminalCount:got.terminals.length, timeout:got.timeout, stopped:got.stopped, errored:got.errored, malformed:got.malformed, elapsedMs:got.elapsedMs,
      stdout:factorCase || got.stdout.length <= 2048 ? got.stdout : { length:got.stdout.length, sha256:hash(got.stdout) },
      stderr:factorCase || got.stderr.length <= 2048 ? got.stderr : { length:got.stderr.length, sha256:hash(got.stderr) } };
    results.push(record); console.log(JSON.stringify(record));
    if (!record.pass) break; // stop on first parity failure
  }
  clearInterval(sampler); await sample();
  await writeFile('browser-result.json', JSON.stringify({ results, blocked, requests, responses, errors, rendererProof }, null, 2) + '\n');
  if (results.length !== names.length || results.some(r => !r.pass) || blocked.length || errors.length || !sandboxed()) process.exitCode = 1;
} finally { clearInterval(sampler); await context.close(); await browser.close(); }
