/* global createAtoNeko, importScripts */
'use strict';

const assetURL = new URL('./assets/neko/', self.location.href);
const outputLimit = 128 * 1024;

function output(type) {
  const buffer = new Uint8Array(4096);
  let used = 0;
  let total = 0;
  return {
    truncated: false,
    flush() {
      if (!used) return;
      const bytes = buffer.slice(0, used);
      self.postMessage({ type, bytes }, [bytes.buffer]);
      used = 0;
    },
    write(source, offset, length) {
      const count = Math.min(length, outputLimit - total);
      this.truncated ||= count < length;
      for (let copied = 0; copied < count;) {
        const n = Math.min(count - copied, buffer.length - used);
        buffer.set(source.subarray(offset + copied, offset + copied + n), used);
        copied += n;
        used += n;
        if (used === buffer.length) this.flush();
      }
      total += count;
      return length;
    },
  };
}

const encoder = new TextEncoder();
const nulSeparated = args => encoder.encode(args.length ? `${args.join('\0')}\0` : '');

function setupFS(FS, request, stdout, stderr, compile) {
  FS.mkdirTree('/ATO/context');
  FS.writeFile('/ATO/code', request.code);
  FS.writeFile('/ATO/input', request.input);
  FS.writeFile('/ATO/options', nulSeparated(request.options));
  FS.writeFile('/ATO/arguments', nulSeparated(request.programArguments));
  FS.chdir('/ATO/context');
  // Only runtime stdin is redirected to /ATO/input in the original runner.
  FS.symlink(compile ? '/dev/null' : '/ATO/input', '/dev/stdin');
  FS.open('/dev/stdin', 'r');
  for (const [minor, path, sink] of [[0, '/dev/stdout', stdout], [1, '/dev/stderr', stderr]]) {
    const device = FS.makedev(64, minor);
    FS.registerDevice(device, {
      open(stream) { stream.seekable = false; },
      write(_stream, source, offset, length) { return sink.write(source, offset, length); },
    });
    FS.mkdev(path, device);
    FS.open(path, 'w');
  }
}

self.onmessage = async ({ data: request }) => {
  self.onmessage = null;
  const stdout = output('stdout');
  const stderr = output('stderr');
  try {
    if (request?.language !== 'neko') throw new Error('Unsupported Neko language');
    if (!(request.code instanceof Uint8Array) || !(request.input instanceof Uint8Array)) {
      throw new Error('Source and stdin must be Uint8Array');
    }
    const validArgs = args => Array.isArray(args) && args.every(arg => typeof arg === 'string' && !arg.includes('\0'));
    if (!validArgs(request.options) || !validArgs(request.programArguments)) {
      throw new Error('Invalid compiler options or program arguments');
    }
    const compileArgs = [...request.options, '/ATO/code'];
    const runArgs = ['/ATO/code', ...request.programArguments];
    const packed = [nulSeparated(compileArgs), nulSeparated(runArgs)];
    if (packed.some(bytes => bytes.length > 128 * 1024)) throw new Error('Neko argv exceeds 128 KiB');

    importScripts(new URL('neko.js', assetURL).href);
    const response = await fetch(new URL('neko.wasm', assetURL));
    if (!response.ok) throw new Error(`Failed to load Neko Wasm (HTTP ${response.status})`);
    const wasmBinary = await response.arrayBuffer();
    async function launch(compile, argc, args, bytecode) {
      const neko = await createAtoNeko({ wasmBinary, noFSInit: true });
      const { FS } = neko;
      setupFS(FS, request, stdout, stderr, compile);
      if (bytecode) FS.writeFile('/ATO/code.n', bytecode);
      const status = await neko.ccall('ato_neko_run', 'number', ['number', 'number', 'array'],
        [+compile, argc, args], { async: true });
      if (!compile) return status;
      return FS.analyzePath('/ATO/code.n').exists ? FS.readFile('/ATO/code.n') : null;
    }
    const bytecode = await launch(true, compileArgs.length, packed[0]);
    const status = await launch(false, runArgs.length, packed[1], bytecode);
    stdout.flush();
    stderr.flush();
    self.postMessage({ type: 'done', code: status & 255, truncated: [stdout.truncated, stderr.truncated] });
  } catch (error) {
    stdout.flush();
    stderr.flush();
    self.postMessage({ type: 'error', message: String(error) });
  }
};
