/* global SWIPL, runWasiSync, importScripts */
'use strict';
importScripts('wasi-host.js');

const assets = new URL('./assets/curry/', self.location.href);
const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });
const maxOutput = 128 * 1024;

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
    write(source) {
      const count = Math.min(source.length, maxOutput - total);
      this.truncated ||= count < source.length;
      for (let pos = 0; pos < count;) {
        const n = Math.min(count - pos, buffer.length - used);
        buffer.set(source.subarray(pos, pos + n), used);
        pos += n;
        used += n;
        if (used === buffer.length) this.flush();
      }
      const first = total === 0 && count > 0;
      total += count;
      if (first) this.flush();
    },
  };
}

async function get(name) {
  const resp = await fetch(new URL(name, assets), { redirect: 'error' });
  if (!resp.ok) throw new Error(`Could not load ${name} (${resp.status})`);
  return resp;
}

function setupFS(FS, files, request, stdout, stderr) {
  for (const [path, content] of files) writeFile(FS, path, content);
  for (const path of ['/ATO/context', '/ATO/home']) FS.mkdirTree(path);
  FS.writeFile('/ATO/code', request.code);
  FS.symlink('/ATO/code', '/ATO/code.curry');
  FS.writeFile('/ATO/input', request.input);
  const nulArgs = args => encoder.encode(args.length ? `${args.join('\0')}\0` : '');
  FS.writeFile('/ATO/options', nulArgs(request.options));
  FS.writeFile('/ATO/arguments', nulArgs(request.programArguments));
  FS.symlink('/ATO/input', '/dev/stdin');
  FS.open('/dev/stdin', 'r');
  for (const [minor, path, sink] of [[0, '/dev/stdout', stdout], [1, '/dev/stderr', stderr]]) {
    const device = FS.makedev(65, minor);
    FS.registerDevice(device, {
      open(stream) { stream.seekable = false; },
      write(_stream, source, offset, length) { sink.write(source.subarray(offset, offset + length)); return length; },
    });
    FS.mkdev(path, device);
    FS.open(path, 'w');
  }
}

function writeFile(FS, path, content) {
  FS.mkdirTree(path.slice(0, path.lastIndexOf('/')) || '/');
  FS.writeFile(path, content);
}

// Only mirror compiler inputs and outputs, never SWI's virtual devices or Web APIs.
function collect(FS, dir, files) {
  for (const name of FS.readdir(dir)) {
    if (name === '.' || name === '..') continue;
    const path = `${dir}/${name}`;
    const mode = FS.lstat(path).mode;
    if (FS.isDir(mode)) collect(FS, path, files);
    else if (/\.(?:[l]?curry|fcy|fint|icurry|acy)$/.test(name) && FS.isFile(FS.stat(path).mode)) {
      files.set(path, FS.readFile(path));
    }
  }
}

function frontendBridge(module, stdout, stderr) {
  return FS => {
    let status = 1;
    try {
      const content = decoder.decode(FS.readFile('/tmp/ato-frontend-args'));
      if (!content.endsWith('\0')) throw new Error('Invalid Curry frontend argv');
      const args = ['pakcs-frontend', ...content.slice(0, -1).split('\0')];
      const cwd = FS.cwd();
      const files = new Map();
      for (const dir of ['/ATO', '/tmp', '/opt/pakcs/lib']) collect(FS, dir, files);
      const result = runWasiSync(module, {
        args, cwd, files, directories: ['/tmp', '/ATO/home'],
        env: [`PWD=${cwd}`, 'HOME=/ATO/home', 'TMPDIR=/tmp', 'LANG=C.UTF-8', 'TZ=UTC'],
        write(fd, bytes) { (fd === 2 ? stderr : stdout).write(bytes); },
      });
      if (result.code === 0) {
        const list = result.readFile('/tmp/ato-pakcs-artifacts');
        const names = list ? decoder.decode(list).split('\n').filter(Boolean) : [];
        for (const name of names.flatMap(name => name.endsWith('.fcy') ? [name, name.slice(0, -4) + '.fint'] : [name])) {
          const url = new URL(name, `https://pakcs.invalid${cwd.endsWith('/') ? cwd : cwd + '/'}`);
          const path = decodeURIComponent(url.pathname);
          if (url.origin !== 'https://pakcs.invalid' || !/^\/(?:ATO|tmp|opt\/pakcs\/lib)\//.test(path) ||
              !/\.(?:fcy|fint|icurry|acy)$/.test(path) || path.split('/').includes('..')) {
            throw new Error(`Invalid Curry frontend output path: ${name}`);
          }
          const bytes = result.readFile(path);
          if (bytes) {
            const previous = files.get(path);
            if (!previous || previous.length !== bytes.length || !bytes.every((byte, i) => byte === previous[i])) {
              writeFile(FS, path, bytes);
            }
          }
        }
      }
      status = result.code;
    } catch (error) {
      stderr.write(encoder.encode(`PAKCS frontend: ${error}\n`));
    }
    FS.writeFile('/tmp/ato-frontend-status', `${status}.\n`);
  };
}

function runCLI(swipl, args) {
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
    if (request?.language !== 'curry_pakcs') throw new Error('Unsupported PAKCS language');
    if (!(request.code instanceof Uint8Array) || !(request.input instanceof Uint8Array)) {
      throw new Error('Source and stdin must be Uint8Array');
    }
    const validArgs = args => Array.isArray(args) && args.every(arg => typeof arg === 'string' && !arg.includes('\0'));
    if (!validArgs(request.options) || !validArgs(request.programArguments) || request.options.includes('--')) {
      throw new Error('Invalid interpreter options or program arguments');
    }
    const [module, packed] = await Promise.all([
      get('pakcs-frontend.wasm').then(resp => resp.arrayBuffer()).then(WebAssembly.compile),
      get('pakcs-files.json').then(resp => resp.json()),
    ]);
    const files = new Map(Object.entries(packed).map(([name, base64]) =>
      [name, Uint8Array.from(atob(base64), c => c.charCodeAt(0))]));
    importScripts(new URL('swipl/swipl-web.js', assets).href);
    let status;
    const swipl = await SWIPL({
      locateFile: name => new URL(`swipl/${name}`, assets).href,
      noFSInit: true,
      ENV: { HOME: '/ATO/home', LANG: 'C.UTF-8' },
      runPakcsFrontend: frontendBridge(module, stdout, stderr),
      onExit: code => { status = code; },
    });
    setupFS(swipl.FS, files, request, stdout, stderr);
    try {
      runCLI(swipl, ['swipl', '-q', '--stack_limit=160m', '-f', '/opt/pakcs/bootstrap.pl',
        '-g', 'ato_main', '-t', 'halt(1)', '--', ...request.options, '--', ...request.programArguments]);
    } catch (error) {
      if (status === undefined || error?.name !== 'ExitStatus') throw error;
    }
    if (status === undefined) throw new Error('PAKCS did not report an exit status');
    stdout.flush();
    stderr.flush();
    self.postMessage({ type: 'done', code: status & 255, truncated: [stdout.truncated, stderr.truncated] });
  } catch (error) {
    stdout.flush();
    stderr.flush();
    self.postMessage({ type: 'error', message: String(error) });
  }
};
