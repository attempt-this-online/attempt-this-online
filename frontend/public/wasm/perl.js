// A fresh, private WebPerl instance per ATO run (classic Worker).
const assetRoot = new URL('./assets/perl/', self.location.href);
const outputLimit = 128 * 1024;
const argvLimit = 1024 * 1024;

async function asset(name) {
  const response = await fetch(new URL(name, assetRoot));
  if (!response.ok) throw new Error(`Could not load Perl asset ${name} (${response.status})`);
  return response.arrayBuffer();
}

function output(type) {
  const chunk = new Uint8Array(4096);
  let length = 0;
  let remaining = outputLimit;
  let truncated = false;
  let lastSent = -Infinity;
  function flush() {
    if (!length) return;
    const bytes = chunk.slice(0, length);
    postMessage({ type, bytes }, [bytes.buffer]);
    length = 0;
    lastSent = performance.now();
  }
  function write(_stream, source, offset, count) {
    const keep = Math.min(remaining, count);
    remaining -= keep;
    if (keep < count) truncated = true;
    for (let cursor = offset; cursor < offset + keep;) {
      const take = Math.min(chunk.length - length, offset + keep - cursor);
      chunk.set(source.subarray(cursor, cursor + take), length);
      length += take;
      cursor += take;
      if (length === chunk.length) flush();
    }
    if (length && performance.now() - lastSent >= 32) flush();
    return count; // The program sees a successful write even after truncation.
  }
  return { write, flush, get truncated() { return truncated; } };
}

self.onmessage = async ({ data: { language, code, input, options, programArguments } }) => {
  // The host terminates the worker after completion or when it reaches the run deadline.
  self.onmessage = null;
  const stdout = output('stdout');
  const stderr = output('stderr');
  try {
    if (language !== 'perl' && language !== 'slashes') throw new Error('Unknown Perl runtime');
    const slashes = language === 'slashes';
    const workingDirectory = slashes ? '/ATO' : '/ATO/context';
    const argv = slashes
      ? ['/opt/slashes/slashes', ...options, 'code', ...programArguments]
      : [...options, '/ATO/code', ...programArguments];
    const encoder = new TextEncoder();
    let argvBytes = 0;
    for (const arg of argv) {
      if (arg.includes('\0')) throw new Error('Arguments cannot contain NUL bytes');
      // Emscripten callMain places both NUL-terminated args and pointers on the Wasm stack.
      argvBytes += encoder.encode(arg).length + 20;
      if (argvBytes > argvLimit) throw new Error('Perl arguments exceed the 1 MiB stack budget');
    }
    const [library, wasmBinary, original] = await Promise.all([
      asset('emperl.data'), asset('emperl.wasm'), slashes ? asset('slashes') : null,
    ]);
    await new Promise((resolve, reject) => {
      self.Module = {
        wasmBinary,
        noInitialRun: true,
        workingDirectory,
        thisProgram: 'perl',
        getPreloadedPackage: () => library,
        onRuntimeInitialized: resolve,
        onAbort: reason => reject(new Error(String(reason))),
        // Request separate virtual devices so their byte writes can be routed directly.
        stdout() {},
        stderr() {},
        print: text => console.warn(text),
        printErr: text => console.warn(text),
      };
      importScripts(new URL('emperl.js', assetRoot).href);
    });
    FS.getStream(1).stream_ops.write = stdout.write;
    FS.getStream(2).stream_ops.write = stderr.write;
    FS.mkdir('/ATO');
    FS.mkdir('/ATO/context');
    FS.writeFile('/ATO/code', code);
    FS.writeFile('/ATO/input', input);
    FS.close(FS.getStream(0));
    FS.open('/ATO/input', 'r', 0, 0, 0);
    FS.chdir(workingDirectory);
    if (slashes) {
      FS.mkdir('/opt/slashes');
      FS.writeFile('/opt/slashes/slashes', new Uint8Array(original));
    }
    let status = 0;
    Module.quit = (code, exception) => {
      if (exception instanceof ExitStatus) status = code;
      throw exception;
    };
    Module.callMain(argv);
    stdout.flush();
    stderr.flush();
    postMessage({ type: 'done', code: status, truncated: [stdout.truncated, stderr.truncated] });
  } catch (error) {
    stdout.flush();
    stderr.flush();
    postMessage({ type: 'error', message: `${error.message || error}` });
  }
};
