// LOCAL PROBE ONLY. Do not copy into public builds; see README.md.
// Classic dedicated worker: one fresh Emscripten/MoarVM instance per run.
'use strict';

const asset = name => new URL(`./assets/raku/${name}`, self.location).href;
const limit = 128 * 1024;
const encoder = new TextEncoder();
const bootstrap = [
  '--libpath=/nqp/lib', '--libpath=/perl6/lib', '--libpath=/perl6/runtime',
  '/perl6/runtime/perl6.moarvm',
];

self.onmessage = async ({ data }) => {
  self.onmessage = null;
  const { language, code, input, options, programArguments } = data;
  const truncated = [false, false];
  const makeStream = (type, index) => {
    let total = 0;
    let size = 0;
    let nextLineFlush = 0;
    const buffer = new Uint8Array(4096);
    function flush() {
      if (!size) return;
      const bytes = buffer.slice(0, size);
      size = 0;
      self.postMessage({ type, bytes }, [bytes.buffer]);
    }
    function write(byte) {
      if (byte == null) { flush(); return; }
      if (total >= limit) { truncated[index] = true; return; }
      total++;
      buffer[size++] = byte;
      if (size === buffer.length || (byte === 10 && performance.now() >= nextLineFlush)) {
        nextLineFlush = performance.now() + 16;
        flush();
      }
    }
    return { write, flush };
  };
  const out = makeStream('stdout', 0);
  const err = makeStream('stderr', 1);
  const diagnostic = (stream, text) => {
    for (const byte of encoder.encode(`${text}\n`)) stream.write(byte);
  };
  try {
    if (language !== 'raku') throw new Error('Unsupported Raku worker language');
    if ([...options, ...programArguments].some(arg => arg.includes('\0'))) {
      throw new Error('Raku arguments cannot contain NUL');
    }
    importScripts(asset('moar.js'));
    let exitCode;
    const mod = await createMoar({
      noInitialRun: true,
      locateFile: asset,
      print: text => diagnostic(out, text),
      printErr: text => diagnostic(err, text),
      stdout: out.write,
      stderr: err.write,
      onExit: code => { exitCode = code; },
      preRun: [m => {
        m.ENV.MVM_SPESH_DISABLE = '1';
        m.ENV.MVM_JIT_DISABLE = '1';
        m.ENV.RAKUDO_HOME = '/perl6';
        m.ENV.NQP_HOME = '/nqp';
        m.ENV.HOME = '/home/web_user';
      }],
    });
    // Emscripten glue includes browser socket fallbacks. Runtime asset fetches
    // have finished; user code must not reach network APIs or load more scripts.
    self.WebSocket = undefined;
    self.XMLHttpRequest = undefined;
    self.fetch = undefined;
    self.importScripts = undefined;
    const fs = mod.FS;
    fs.mkdir('/ATO');
    fs.mkdir('/ATO/context');
    fs.writeFile('/ATO/code', code);
    fs.writeFile('/ATO/input', input);
    fs.chmod('/ATO/input', 0o444);
    fs.close(fs.getStream(0));
    fs.unlink('/dev/stdin');
    fs.symlink('/ATO/input', '/dev/stdin');
    fs.open('/dev/stdin', 'r');
    fs.chdir('/ATO/context');
    let result;
    try {
      result = mod.callMain([...bootstrap, ...options, '/ATO/code', ...programArguments]);
    } catch (error) {
      if (!Number.isInteger(exitCode) && error?.name !== 'ExitStatus') throw error;
      result = error.status;
    }
    out.flush();
    err.flush();
    const status = exitCode ?? result;
    if (!Number.isInteger(status)) throw new Error('No exit status from MoarVM');
    self.postMessage({ type: 'done', code: status, truncated });
  } catch (error) {
    out.flush();
    err.flush();
    self.postMessage({ type: 'error', message: error?.message || String(error) });
  }
};
