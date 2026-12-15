/* global createAtoOcaml, importScripts */
'use strict';

const assetURL = new URL('./assets/ml/', self.location.href);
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
  FS.writeFile('/ATO/code', request.code);
  FS.writeFile('/ATO/input', request.input);
  const nulSeparated = args => new TextEncoder().encode(args.length ? `${args.join('\0')}\0` : '');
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

// The build writes deterministic records: byte lengths of ASCII path and payload,
// followed by the path and file bytes. This is a trusted, same-origin asset.
function mountBundle(FS, bundle) {
  const view = new DataView(bundle.buffer, bundle.byteOffset, bundle.byteLength);
  const decoder = new TextDecoder();
  for (let cursor = 0; cursor < bundle.length;) {
    const pathLength = view.getUint32(cursor, true);
    const size = view.getUint32(cursor + 4, true);
    cursor += 8;
    if (cursor + pathLength + size > bundle.length) throw new Error('Incomplete OCaml standard library');
    const path = decoder.decode(bundle.subarray(cursor, cursor + pathLength));
    cursor += pathLength;
    FS.mkdirTree(path.slice(0, path.lastIndexOf('/')));
    FS.writeFile(path, bundle.subarray(cursor, cursor + size), { canOwn: true });
    cursor += size;
  }
}

self.onmessage = async ({ data: request }) => {
  self.onmessage = null;
  const stdout = output('stdout');
  const stderr = output('stderr');
  try {
    if (request?.language !== 'ocaml') throw new Error('Unsupported ML language');
    if (!(request.code instanceof Uint8Array) || !(request.input instanceof Uint8Array)) {
      throw new Error('Source and stdin must be Uint8Array');
    }
    const validArgs = args => Array.isArray(args) && args.every(arg => typeof arg === 'string' && !arg.includes('\0'));
    if (!validArgs(request.options) || !validArgs(request.programArguments)) {
      throw new Error('Invalid interpreter options or program arguments');
    }
    importScripts(new URL('ocamlrun.js', assetURL).href);
    const files = await fetch(new URL('stdlib.bin', assetURL));
    if (!files.ok) throw new Error(`Could not load OCaml standard library: ${files.status}`);
    const bundle = new Uint8Array(await files.arrayBuffer());
    let status;
    const ocaml = await createAtoOcaml({
      locateFile: name => new URL(name, assetURL).href,
      thisProgram: '/usr/bin/ocamlrun',
      noInitialRun: true,
      noFSInit: true,
      onExit: code => { status = code; },
    });
    setupFS(ocaml.FS, request, stdout, stderr);
    mountBundle(ocaml.FS, bundle);
    ocaml.callMain(['/usr/bin/ocaml', ...request.options, '/ATO/code', ...request.programArguments]);
    if (status === undefined) throw new Error('OCaml did not report an exit status');
    stdout.flush();
    stderr.flush();
    self.postMessage({ type: 'done', code: status & 255, truncated: [stdout.truncated, stderr.truncated] });
  } catch (error) {
    stdout.flush();
    stderr.flush();
    self.postMessage({ type: 'error', message: String(error) });
  }
};
