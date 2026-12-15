/* global createAtoCbqn, importScripts */
'use strict';

const assetURL = new URL('./assets/webvm/', self.location.href);
const outputLimit = 128 * 1024;
const encoder = new TextEncoder();
const nulSeparated = args => encoder.encode(args.length ? `${args.join('\0')}\0` : '');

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

function setupEmscriptenFS(FS, request, stdout, stderr) {
  FS.mkdirTree('/ATO/context');
  FS.writeFile('/ATO/code', request.code);
  FS.writeFile('/ATO/input', request.input);
  FS.writeFile('/ATO/options', nulSeparated(request.options));
  FS.writeFile('/ATO/arguments', nulSeparated(request.programArguments));
  FS.chdir('/ATO/context');

  // Model the runner's file redirection, including seekable stdin.
  FS.symlink('/ATO/input', '/dev/stdin');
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

async function runCbqn(request, stdout, stderr) {
  importScripts(new URL('cbqn.js', assetURL).href);
  let status;
  const runtime = await createAtoCbqn({
    locateFile: name => new URL(name, assetURL).href,
    thisProgram: 'BQN',
    noInitialRun: true,
    noFSInit: true,
    onExit: code => { status = code; },
  });
  setupEmscriptenFS(runtime.FS, request, stdout, stderr);
  runtime.callMain([...request.options, '/ATO/code', ...request.programArguments]);
  if (status === undefined) throw new Error('CBQN did not report an exit status');
  return status;
}

async function runGoal(request, stdout, stderr) {
  const [{ default: WASI }, { File, OpenFile, Directory, PreopenDirectory, ConsoleStdout }, response] =
    await Promise.all([
      import(new URL('wasi/wasi.js', assetURL).href),
      import(new URL('wasi/fs_mem.js', assetURL).href),
      fetch(new URL('goal.wasm', assetURL).href),
    ]);
  if (!response.ok) throw new Error(`Goal asset: HTTP ${response.status}`);
  const input = new File(request.input);
  const root = new PreopenDirectory('/', new Map([
    ['ATO', new Directory([
      ['context', new Directory([])],
      ['code', new File(request.code)],
      ['input', input],
      ['options', new File(nulSeparated(request.options))],
      ['arguments', new File(nulSeparated(request.programArguments))],
    ])],
    ['tmp', new Directory([])],
  ]));
  const args = ['goal', ...request.options, '/ATO/code', ...request.programArguments];
  const wasi = new WASI(
    args,
    ['PWD=/ATO/context', 'HOME=/ATO/context', 'TMPDIR=/tmp', 'GOMEMLIMIT=192MiB'],
    [new OpenFile(input),
      new ConsoleStdout(bytes => stdout.write(bytes, 0, bytes.length)),
      new ConsoleStdout(bytes => stderr.write(bytes, 0, bytes.length)),
      root],
    { debug: false },
  );
  // browser_wasi_shim 0.4.2 sizes argv in UTF-16 units but writes UTF-8.
  const argBytes = args.reduce((length, arg) => length + encoder.encode(arg).length + 1, 0);
  wasi.wasiImport.args_sizes_get = (argc, argvBufferSize) => {
    const view = new DataView(wasi.inst.exports.memory.buffer);
    view.setUint32(argc, args.length, true);
    view.setUint32(argvBufferSize, argBytes, true);
    return 0;
  };
  const { instance } = await WebAssembly.instantiate(await response.arrayBuffer(), {
    wasi_snapshot_preview1: wasi.wasiImport,
  });
  return wasi.start(instance);
}

self.onmessage = async ({ data: request }) => {
  self.onmessage = null;
  const stdout = output('stdout');
  const stderr = output('stderr');
  try {
    const execute = request?.language === 'bqn' ? runCbqn : request?.language === 'goal' ? runGoal : null;
    if (!execute) throw new Error('Unsupported webvm language');
    if (!(request.code instanceof Uint8Array) || !(request.input instanceof Uint8Array)) {
      throw new Error('Source and stdin must be Uint8Array');
    }
    const validArgs = args => Array.isArray(args) && args.every(arg => typeof arg === 'string' && !arg.includes('\0'));
    if (!validArgs(request.options) || !validArgs(request.programArguments)) {
      throw new Error('Invalid interpreter options or program arguments');
    }
    const status = await execute(request, stdout, stderr);
    stdout.flush();
    stderr.flush();
    self.postMessage({ type: 'done', code: status & 255, truncated: [stdout.truncated, stderr.truncated] });
  } catch (error) {
    stdout.flush();
    stderr.flush();
    self.postMessage({ type: 'error', message: String(error) });
  }
};
