/* global createAtoWhython, importScripts */
'use strict';

const assetURL = new URL('./assets/whython/', self.location.href);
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

function setupFS(FS, request, library, osSource, exceptionally, stdout, stderr) {
  FS.mkdirTree('/ATO/context');
  FS.writeFile('/ATO/code', request.code);
  FS.writeFile('/ATO/input', request.input);
  const nulSeparated = args => new TextEncoder().encode(args.length ? `${args.join('\0')}\0` : '');
  FS.writeFile('/ATO/options', nulSeparated(request.options));
  FS.writeFile('/ATO/arguments', nulSeparated(request.programArguments));
  FS.mkdirTree('/usr/local/lib/python3.10/lib-dynload');
  FS.writeFile('/usr/local/lib/python3.10/os.py', osSource);
  FS.writeFile('/usr/local/lib/python310.zip', library);
  if (exceptionally) {
    FS.mkdir('/opt');
    FS.writeFile('/opt/exceptionally.why', exceptionally);
  }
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

self.onmessage = async ({ data: request }) => {
  self.onmessage = null;
  const stdout = output('stdout');
  const stderr = output('stderr');
  try {
    const useExceptionally = request?.language === 'exceptionally';
    if (!useExceptionally && request?.language !== 'whython') throw new Error('Unsupported Whython language ID');
    if (!(request.code instanceof Uint8Array) || !(request.input instanceof Uint8Array)) {
      throw new Error('Source and stdin must be Uint8Array');
    }
    const validArgs = args => Array.isArray(args) && args.every(arg => typeof arg === 'string' && !arg.includes('\0'));
    if (!validArgs(request.options) || !validArgs(request.programArguments)) {
      throw new Error('Invalid interpreter options or program arguments');
    }
    importScripts(new URL('python.js', assetURL).href);
    async function readAsset(name) {
      const response = await fetch(new URL(name, assetURL));
      if (!response.ok) throw new Error(`Could not load Whython asset ${name}: ${response.status}`);
      return new Uint8Array(await response.arrayBuffer());
    }
    let status;
    const [python, library, osSource, exceptionally] = await Promise.all([
      createAtoWhython({
        locateFile: name => new URL(name, assetURL).href,
        thisProgram: '/usr/local/bin/python',
        noInitialRun: true,
        noFSInit: true,
        onExit: code => { status = code; },
      }),
      readAsset('python310.zip'),
      readAsset('os.py'),
      useExceptionally ? readAsset('exceptionally.why') : null,
    ]);
    setupFS(python.FS, request, library, osSource, exceptionally, stdout, stderr);
    // Do not insert `--`: -c, -m, -- and other options are parsed by the real CLI.
    const entry = useExceptionally ? ['/opt/exceptionally.why'] : [];
    python.callMain([...entry, ...request.options, '/ATO/code', ...request.programArguments]);
    if (status === undefined) throw new Error('Whython did not report an exit status');
    stdout.flush();
    stderr.flush();
    self.postMessage({ type: 'done', code: status & 255, truncated: [stdout.truncated, stderr.truncated] });
  } catch (error) {
    stdout.flush();
    stderr.flush();
    self.postMessage({ type: 'error', message: String(error) });
  }
};
