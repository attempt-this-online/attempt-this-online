'use strict';

const assetURL = new URL('./assets/ruby/', self.location.href);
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

async function getFiles() {
  const response = await fetch(new URL('ruby-files.bin.gz', assetURL), { credentials: 'same-origin' });
  if (!response.ok || !response.body) throw new Error(`Could not load Ruby library files (${response.status})`);
  const stream = response.body.pipeThrough(new DecompressionStream('gzip'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

const text = new TextEncoder();
const nulSeparated = args => text.encode(args.length ? `${args.join('\0')}\0` : '');
const validArgs = args => Array.isArray(args) && args.every(arg => typeof arg === 'string' && !arg.includes('\0'));

function filesystem(bundle, request, { Directory, File, PreopenDirectory }) {
  const tree = new Map();
  function insert(path, value) {
    const nodes = path.split('/').slice(1);
    const leaf = nodes.pop();
    let contents = tree;
    for (const node of nodes) {
      if (!contents.has(node)) contents.set(node, new Map());
      contents = contents.get(node);
    }
    contents.set(leaf, value);
  }
  const view = new DataView(bundle.buffer, bundle.byteOffset, bundle.byteLength);
  const decoder = new TextDecoder('utf-8', { fatal: true });
  for (let offset = 0; offset < bundle.length;) {
    if (bundle.length - offset < 8) throw new Error('Invalid Ruby library bundle header');
    const pathEnd = offset + 8 + view.getUint32(offset, true);
    const dataEnd = pathEnd + view.getUint32(offset + 4, true);
    if (dataEnd > bundle.length) throw new Error('Truncated Ruby library bundle');
    const path = decoder.decode(bundle.subarray(offset + 8, pathEnd));
    if (!(path.startsWith('/usr/local/lib/ruby/') || path.startsWith('/opt/')) || path.split('/').includes('..')) {
      throw new Error('Invalid Ruby library path');
    }
    insert(path, new File(bundle.subarray(pathEnd, dataEnd)));
    offset = dataEnd;
  }
  insert('/ATO/context', new Directory([]));
  insert('/tmp', new Directory([]));
  insert('/ATO/code', new File(request.code));
  const input = new File(request.input);
  insert('/ATO/input', input);
  insert('/ATO/options', new File(nulSeparated(request.options)));
  insert('/ATO/arguments', new File(nulSeparated(request.programArguments)));
  // Construct parent/child inodes bottom-up so the shim can set parent metadata.
  const entries = map => new Map(Array.from(map, ([name, node]) =>
    [name, node instanceof Map ? new Directory(entries(node)) : node]));
  return { root: new PreopenDirectory('/', entries(tree)), input };
}

async function getModule() {
  const response = await fetch(new URL('ruby.wasm', assetURL), { credentials: 'same-origin' });
  if (!response.ok) throw new Error(`Could not load Ruby Wasm (${response.status})`);
  if (response.headers.get('Content-Type') === 'application/wasm') return WebAssembly.compileStreaming(response);
  return WebAssembly.compile(await response.arrayBuffer());
}

function argv({ language, options, programArguments }) {
  const tail = ['/ATO/code', ...programArguments];
  switch (language) {
    case 'ruby': return ['-C/ATO/context', ...options, ...tail];
    case 'brainflak': return ['-C/ATO/context', '/opt/brain-flak/brain_flak.rb', ...options, '-f', '/ATO/input', ...tail];
    case 'labyrinth': return ['-C/ATO/context', '/opt/labyrinth/interpreter.rb', ...options, ...tail];
    default: throw new Error('Unsupported Ruby runtime language');
  }
}

self.onmessage = async ({ data: request }) => {
  self.onmessage = null;
  const stdout = output('stdout');
  const stderr = output('stderr');
  try {
    if (!(request?.code instanceof Uint8Array) || !(request.input instanceof Uint8Array)) {
      throw new Error('Source and stdin must be Uint8Array');
    }
    if (!validArgs(request.options) || !validArgs(request.programArguments)) {
      throw new Error('Invalid interpreter options or program arguments');
    }
    const args = argv(request);
    const [{ default: WASI }, fs, defs, module, files] = await Promise.all([
      import(new URL('wasi.js', assetURL).href),
      import(new URL('fs_mem.js', assetURL).href),
      import(new URL('wasi_defs.js', assetURL).href),
      getModule(), getFiles(),
    ]);
    const { root, input } = filesystem(files, request, fs);
    // Brain-Flak reads /ATO/input using -f, not via stdin.
    const stdin = request.language === 'brainflak' ? new fs.File(new Uint8Array()) : input;
    class PipeOutput extends fs.ConsoleStdout {
      fd_fdstat_get() {
        const result = super.fd_fdstat_get();
        result.fdstat.fs_filetype = defs.FILETYPE_UNKNOWN;
        return result;
      }
      fd_filestat_get() {
        const result = super.fd_filestat_get();
        result.filestat.filetype = defs.FILETYPE_UNKNOWN;
        return result;
      }
    }
    const wasi = new WASI(['ruby', ...args], ['PWD=/ATO/context', 'HOME=/ATO/context', 'LANG=C.UTF-8'], [
      new fs.OpenFile(stdin),
      new PipeOutput(bytes => stdout.write(bytes, 0, bytes.length)),
      new PipeOutput(bytes => stderr.write(bytes, 0, bytes.length)),
      root,
    ], { debug: false });
    const instance = await WebAssembly.instantiate(module, { wasi_snapshot_preview1: wasi.wasiImport });
    const status = wasi.start(instance);
    stdout.flush();
    stderr.flush();
    self.postMessage({ type: 'done', code: status & 255, truncated: [stdout.truncated, stderr.truncated] });
  } catch (error) {
    stdout.flush();
    stderr.flush();
    self.postMessage({ type: 'error', message: String(error) });
  }
};
