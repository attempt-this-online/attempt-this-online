/* global createAtoTex, createAtoTex4ht, importScripts */
'use strict';

const assetURL = new URL('./assets/tex/', self.location.href);
const context = '/ATO/context';
const limit = 128 * 1024;
const fileWriteBudget = 32 * 1024 * 1024;
const fileNodeBudget = 4096;
const encode = new TextEncoder();
const decode = new TextDecoder();

function output(type) {
  const buffer = new Uint8Array(4096);
  let used = 0, total = 0;
  return {
    truncated: false,
    flush() {
      if (used === 0) return;
      const bytes = buffer.slice(0, used);
      self.postMessage({ type, bytes }, [bytes.buffer]);
      used = 0;
    },
    write(source, offset, length) {
      const count = Math.min(length, limit - total);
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
    text(str) {
      const bytes = encode.encode(str);
      this.write(bytes, 0, bytes.length);
    },
  };
}

// ATO tree archives are gzip streams of [name bytes, content bytes, name, content].
async function readTree() {
  const response = await fetch(new URL('texmf.data.gz', assetURL));
  if (!response.ok || !response.body) throw new Error('Could not load the TeX Live data tree');
  return new Uint8Array(await new Response(response.body.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer());
}

function installTree(FS, bytes) {
  const header = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const directories = new Set(['/texmf']);
  FS.mkdir('/texmf');
  for (let pos = 0; pos < bytes.length;) {
    if (pos + 8 > bytes.length) throw new Error('Invalid TeX Live data tree');
    const nameLength = header.getUint32(pos, true);
    const length = header.getUint32(pos + 4, true);
    pos += 8;
    if (pos + nameLength + length > bytes.length) throw new Error('Invalid TeX Live data tree');
    const path = `/texmf/${decode.decode(bytes.subarray(pos, pos + nameLength))}`;
    pos += nameLength;
    const dir = path.slice(0, path.lastIndexOf('/'));
    if (!directories.has(dir)) {
      FS.mkdirTree(dir);
      for (let parent = dir; !directories.has(parent); parent = parent.slice(0, parent.lastIndexOf('/'))) {
        directories.add(parent);
      }
    }
    FS.writeFile(path, bytes.subarray(pos, pos + length), { canOwn: true });
    FS.chmod(path, 0o444);
    pos += length;
  }
  for (const dir of directories) FS.chmod(dir, 0o555);
}

function prepare({ FS, ENV }, tree, request, stderr) {
  installTree(FS, tree);
  FS.mkdirTree(context);
  FS.writeFile('/ATO/code', request.code);
  FS.writeFile('/ATO/input', request.input);
  const nulSeparated = args => encode.encode(args.length ? `${args.join('\0')}\0` : '');
  FS.writeFile('/ATO/options', nulSeparated(request.options));
  FS.writeFile('/ATO/arguments', nulSeparated(request.programArguments));
  FS.chdir(context);
  FS.symlink('/dev/null', '/dev/stdin');
  FS.open('/dev/stdin', 'r');
  const log = FS.makedev(65, 0);
  FS.registerDevice(log, {
    open(stream) { stream.seekable = false; },
    write(_stream, source, offset, length) { return stderr.write(source, offset, length); },
  });
  FS.mkdev('/dev/stderr', log);
  FS.symlink('/dev/stderr', '/dev/stdout');
  FS.open('/dev/stdout', 'w');
  FS.open('/dev/stderr', 'w');
  ENV.TEXMFCNF = '/texmf/web2c';
  ENV.TEXMFROOT = '/';
  ENV.TEXMFDIST = '/texmf';
  ENV.TEXMF = '/texmf';
  ENV.TEXMFVAR = '/texmf';
  ENV.TEXFORMATS = '.:/texmf/web2c';
  ENV.TEXMFOUTPUT = context;
  ENV.HOME = '/';
}

function boundWrites(FS) {
  // MEMFS data lives outside the bounded Wasm heap. Bound newly written bytes
  // as well (including overwrites), so TeX loops cannot build unbounded files.
  // All MEMFS regular files share the same stream operations object.
  const directoryOps = FS.lookupPath(context).node.node_ops;
  const mknod = directoryOps.mknod;
  let nodes = 0;
  directoryOps.mknod = (...args) => {
    if (++nodes > fileNodeBudget) throw new FS.ErrnoError(51); // WASI ENOSPC
    return mknod(...args);
  };
  const fileOps = FS.lookupPath('/ATO/code').node.stream_ops;
  const write = fileOps.write;
  let written = 0;
  fileOps.write = (stream, bytes, offset, length, position, canOwn) => {
    const cost = length + Math.max(0, position - stream.node.usedBytes);
    if (written + cost > fileWriteBudget) throw new FS.ErrnoError(51); // WASI ENOSPC
    written += cost;
    return write(stream, bytes, offset, length, position, canOwn);
  };
}

async function invoke(factory, name, tree, request, stderr, args, setup) {
  let status;
  const module = await factory({
    locateFile: filename => new URL(filename, assetURL).href,
    thisProgram: `/bin/${name}`,
    noInitialRun: true,
    noFSInit: true,
    onExit: code => { status = code; },
    preRun: [instance => prepare(instance, tree, request, stderr)],
  });
  setup(module.FS);
  // Kpathsea resolves argv[0] up front, even with TEXMFCNF provided.
  module.FS.mkdirTree('/bin');
  module.FS.writeFile(`/bin/${name}`, '');
  boundWrites(module.FS);
  module.callMain(args);
  if (status === undefined) throw new Error(`${name} did not report an exit status`);
  return { FS: module.FS, status: status & 255 };
}

function copyContext(source, destination) {
  // Traverse only mutable context; the identical read-only package inputs are
  // loaded independently and aren't scanned or copied back out of TeX MEMFS.
  const pending = [context];
  while (pending.length) {
    const dir = pending.pop();
    for (const name of source.readdir(dir)) {
      if (name === '.' || name === '..') continue;
      const path = `${dir}/${name}`;
      const mode = source.lstat(path).mode;
      if (source.isDir(mode)) {
        destination.mkdir(path);
        pending.push(path);
      } else if (source.isFile(mode)) {
        destination.writeFile(path, source.readFile(path), { canOwn: true });
      }
    }
  }
}

function catHtml(FS, stdout, stderr) {
  const path = `${context}/tex.html`;
  let stream;
  try { stream = FS.open(path, 'r'); }
  catch (error) {
    if (error.errno !== 44) throw error; // WASI ENOENT
    stderr.text(`cat: ${path}: No such file or directory\n`);
    return;
  }
  try {
    const bytes = new Uint8Array(limit + 1);
    const count = FS.read(stream, bytes, 0, bytes.length);
    stdout.write(bytes, 0, count);
  } finally {
    FS.close(stream);
  }
}

self.onmessage = async ({ data: request }) => {
  self.onmessage = null;
  const stdout = output('stdout'), stderr = output('stderr');
  try {
    if (request?.language !== 'tex') throw new Error('Unsupported TeX toolchain language');
    if (!(request.code instanceof Uint8Array) || !(request.input instanceof Uint8Array)) {
      throw new Error('Source and stdin must be Uint8Array');
    }
    const validArgs = args => Array.isArray(args) && args.every(arg => typeof arg === 'string' && !arg.includes('\0'));
    if (!validArgs(request.options) || !validArgs(request.programArguments)) {
      throw new Error('Invalid TeX options or program arguments');
    }
    importScripts(new URL('tex-engine.js', assetURL).href, new URL('tex4ht-engine.js', assetURL).href);
    const tree = await readTree();
    const tex = await invoke(createAtoTex, 'tex', tree, request, stderr,
      ['-interaction', 'nonstopmode', ...request.options, `${context}/tex.tex`], FS => {
        const stream = FS.open(`${context}/tex.tex`, 'w');
        FS.write(stream, request.input, 0, request.input.length);
        FS.write(stream, request.code, 0, request.code.length);
        FS.close(stream);
      });
    // The runner deliberately continues even if TeX exits nonzero. The exit
    // status belongs to tex4ht, not TeX or the final cat.
    const converted = await invoke(createAtoTex4ht, 'tex4ht', tree, request, stderr,
      [`${context}/tex.dvi`, ...request.programArguments], FS => copyContext(tex.FS, FS));
    catHtml(converted.FS, stdout, stderr);
    stdout.flush();
    stderr.flush();
    self.postMessage({ type: 'done', code: converted.status, truncated: [stdout.truncated, stderr.truncated] });
  } catch (error) {
    stdout.flush();
    stderr.flush();
    self.postMessage({ type: 'error', message: String(error) });
  }
};
