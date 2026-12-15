/* global createAtoScript, importScripts */
'use strict';

const assetURL = new URL('./assets/script/', self.location.href);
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
  FS.mkdir('/ATO');
  FS.writeFile('/ATO/code', request.code);
  FS.writeFile('/ATO/input', request.input);
  const encoder = new TextEncoder();
  const nulSeparated = args => encoder.encode(args.length ? `${args.join('\0')}\0` : '');
  FS.writeFile('/ATO/options', nulSeparated(request.options));
  FS.writeFile('/ATO/arguments', nulSeparated(request.programArguments));
  FS.writeFile('/request.json', encoder.encode(JSON.stringify({
    language: request.language, options: request.options.map(x => x.toWellFormed()),
    programArguments: request.programArguments.map(x => x.toWellFormed()),
  })));

  // QuickJS reads redirected stdin bytes from /ATO/input through its fixed-file bridge.
  FS.open('/ATO/input', 'r');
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
    if (!['knight', 'k_ok'].includes(request?.language)) throw new Error('Unsupported script language');
    if (!(request.code instanceof Uint8Array) || !(request.input instanceof Uint8Array)) {
      throw new Error('Source and stdin must be Uint8Array');
    }
    const validArgs = args => Array.isArray(args) && args.every(arg => typeof arg === 'string' && !arg.includes('\0'));
    if (!validArgs(request.options) || !validArgs(request.programArguments)) {
      throw new Error('Invalid interpreter options or program arguments');
    }
    importScripts(new URL('script.js', assetURL).href);
    let status;
    const engine = await createAtoScript({
      locateFile: name => new URL(name, assetURL).href,
      noInitialRun: true,
      noFSInit: true,
      onExit: code => { status = code; },
    });
    setupFS(engine.FS, request, stdout, stderr);
    engine.callMain([request.language]);
    if (status === undefined) throw new Error('Script interpreter did not report an exit status');
    stdout.flush();
    stderr.flush();
    self.postMessage({ type: 'done', code: status & 255, truncated: [stdout.truncated, stderr.truncated] });
  } catch (error) {
    stdout.flush();
    stderr.flush();
    self.postMessage({ type: 'error', message: String(error) });
  }
};
