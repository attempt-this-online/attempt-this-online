/* global createSpecialPicat, importScripts */
'use strict';

const assetURL = new URL('./assets/special/', self.location.href);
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

function setupFS(FS, request, stdout, stderr) {
  FS.mkdirTree('/ATO/context');
  FS.writeFile('/ATO/code.pi', request.code);
  FS.writeFile('/ATO/input', request.input);
  const nulSeparated = args => new TextEncoder().encode(args.length ? `${args.join('\0')}\0` : '');
  FS.writeFile('/ATO/options', nulSeparated(request.options));
  FS.writeFile('/ATO/arguments', nulSeparated(request.programArguments));
  FS.chdir('/ATO/context');

  // Model shell redirection from a seekable file, as opposed to a TTY or text callback.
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
    if (request?.language !== 'picat') throw new Error('Unsupported Picat language');
    if (!(request.code instanceof Uint8Array) || !(request.input instanceof Uint8Array)) {
      throw new Error('Source and stdin must be Uint8Array');
    }
    const validArgs = args => Array.isArray(args) && args.every(arg => typeof arg === 'string' && !arg.includes('\0'));
    if (!validArgs(request.options) || !validArgs(request.programArguments)) {
      throw new Error('Invalid interpreter options or program arguments');
    }
    importScripts(new URL('picat.js', assetURL).href);
    let status;
    const picat = await createSpecialPicat({
      locateFile: name => new URL(name, assetURL).href,
      noFSInit: true,
      thisProgram: '/opt/picat/picat',
      onExit: value => { status = value; },
      preRun: [module => { module.ENV.PICATPATH = '/opt/picat/lib'; }],
    });
    setupFS(picat.FS, request, stdout, stderr);
    picat.callMain([...request.options, '/ATO/code.pi', ...request.programArguments]);
    if (!Number.isInteger(status)) throw new Error('Picat did not report an exit status');
    stdout.flush();
    stderr.flush();
    self.postMessage({ type: 'done', code: status, truncated: [stdout.truncated, stderr.truncated] });
  } catch (error) {
    stdout.flush();
    stderr.flush();
    self.postMessage({ type: 'error', message: error?.message || (Number.isInteger(error?.errno) ? `Filesystem error ${error.errno}` : String(error)) });
  }
};
