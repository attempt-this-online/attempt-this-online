/* global SWIPL, importScripts */
'use strict';

const assetURL = new URL('./assets/swipl/', self.location.href);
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
  FS.symlink('/ATO/code', '/ATO/code.pl');
  FS.writeFile('/ATO/input', request.input);
  const nulSeparated = args => new TextEncoder().encode(args.length ? `${args.join('\0')}\0` : '');
  FS.writeFile('/ATO/options', nulSeparated(request.options));
  FS.writeFile('/ATO/arguments', nulSeparated(request.programArguments));
  FS.chdir('/ATO/context');

  // Keep stdin seekable, as in the Linux runner, and write bytes rather than JS strings.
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

function runCLI(swipl, args) {
  // Match upstream src/pl-main.c's non-Windows CLI, not its JS query API.
  const argv = swipl._malloc((args.length + 1) * 4);
  args.forEach((arg, i) => swipl.setValue(argv + 4 * i, swipl.stringToNewUTF8(arg), '*'));
  swipl.setValue(argv + 4 * args.length, 0, '*');
  if (!swipl._PL_initialise(args.length, argv)) swipl._PL_halt(1);
  return swipl._PL_halt(swipl._PL_toplevel() ? 0 : 1);
}

self.onmessage = async ({ data: request }) => {
  self.onmessage = null;
  const stdout = output('stdout');
  const stderr = output('stderr');
  try {
    if (request?.language !== 'prolog_swi') throw new Error('Unsupported SWI-Prolog language');
    if (!(request.code instanceof Uint8Array) || !(request.input instanceof Uint8Array)) {
      throw new Error('Source and stdin must be Uint8Array');
    }
    const validArgs = args => Array.isArray(args) && args.every(arg => typeof arg === 'string' && !arg.includes('\0'));
    if (!validArgs(request.options) || !validArgs(request.programArguments)) {
      throw new Error('Invalid interpreter options or program arguments');
    }
    importScripts(new URL('swipl-web.js', assetURL).href);
    let status;
    const swipl = await SWIPL({
      locateFile: name => new URL(name, assetURL).href,
      noFSInit: true,
      onExit: code => { status = code; },
    });
    setupFS(swipl.FS, request, stdout, stderr);
    try {
      runCLI(swipl, ['swipl', '-q', '-f', ...request.options, ...request.programArguments, '/ATO/code']);
    } catch (error) {
      if (status === undefined || error?.name !== 'ExitStatus') throw error;
    }
    if (status === undefined) throw new Error('SWI-Prolog did not report an exit status');
    stdout.flush();
    stderr.flush();
    self.postMessage({ type: 'done', code: status & 255, truncated: [stdout.truncated, stderr.truncated] });
  } catch (error) {
    stdout.flush();
    stderr.flush();
    self.postMessage({ type: 'error', message: String(error) });
  }
};
