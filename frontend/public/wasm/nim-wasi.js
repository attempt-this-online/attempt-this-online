/* global createAtoNim, importScripts, runWasi */
'use strict';

importScripts('./wasi-host.js');

const nimAssets = new URL('./assets/nim/', self.location.href);
const clangAssets = new URL('./assets/clang/', self.location.href);
const outputLimit = 128 * 1024;
const outputChunk = 8 * 1024;
const generatedLimit = 16 * 1024 * 1024;
const cwd = '/ATO/context';
const nimCache = '/ATO/cache';
const source = '/ATO/code.nim';
const exe = `${nimCache}/code`;
const resource = '/lib/clang/22';
const library = '/lib/wasm32-wasi';
const text = new TextEncoder();
const decode = new TextDecoder('utf-8', { fatal: true });

async function getGzip(base, name) {
  const response = await fetch(new URL(name, base));
  if (!response.ok || !response.body) {
    throw new Error(`Could not load Nim dependency ${name} (HTTP ${response.status})`);
  }
  return new Response(response.body.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
}

function unpack(buffer) {
  const size = new DataView(buffer).getUint32(0, true);
  const rows = JSON.parse(decode.decode(new Uint8Array(buffer, 4, size)));
  const files = new Map();
  let offset = 4 + size;
  for (const [path, length] of rows) {
    files.set(path, new Uint8Array(buffer, offset, length));
    offset += length;
  }
  if (offset !== buffer.byteLength) throw new Error('Invalid Nim/Clang file pack');
  return files;
}

function compileOptions(options) {
  return options.map(option => {
    if (/^(?:-d:|--define:)[A-Za-z_][A-Za-z0-9_]*(?:=[^\x00\r\n]*)?$/.test(option) ||
        /^--(?:assertions|checks|boundChecks|overflowChecks|rangeChecks|stackTrace|lineTrace|hints|warnings):(?:on|off)$/.test(option) ||
        /^--mm:(?:arc|orc)$/.test(option) || /^--opt:(?:none|speed|size)$/.test(option)) return option;
    throw new Error(`Unsupported browser Nim option: ${JSON.stringify(option).slice(0, 160)}`);
  });
}

function output() {
  const buffers = [new Uint8Array(outputLimit), new Uint8Array(outputLimit)];
  const size = [0, 0], sent = [0, 0], truncated = [false, false];
  function flushStream(i) {
    if (size[i] === sent[i]) return;
    while (sent[i] !== size[i]) {
      const end = Math.min(size[i], sent[i] + outputChunk);
      const bytes = buffers[i].slice(sent[i], end);
      sent[i] = end;
      self.postMessage({ type: i === 0 ? 'stdout' : 'stderr', bytes }, [bytes.buffer]);
    }
  }
  function flush() { flushStream(0); flushStream(1); }
  return {
    write(fd, bytes) {
      const i = fd - 1;
      const n = Math.min(bytes.length, outputLimit - size[i]);
      truncated[i] ||= n < bytes.length;
      if (!n) return;
      buffers[i].set(bytes.subarray(0, n), size[i]);
      size[i] += n;
      if (!sent[i] || size[i] - sent[i] >= outputChunk || size[i] === outputLimit) flushStream(i);
    },
    flush,
    done(code) { flush(); self.postMessage({ type: 'done', code: code & 255, truncated }); },
  };
}

function requestFiles(request) {
  const nulSeparated = args => text.encode(args.length ? `${args.join('\0')}\0` : '');
  return new Map([
    [source, request.code], ['/ATO/code', request.code], ['/ATO/input', request.input],
    ['/ATO/options', nulSeparated(request.options)], ['/ATO/arguments', nulSeparated(request.programArguments)],
  ]);
}

async function generateC(files, options, streams) {
  importScripts(new URL('nim.js', nimAssets).href);
  let status;
  const [nim, stdlib] = await Promise.all([
    createAtoNim({
      locateFile: name => new URL(name, nimAssets).href,
      thisProgram: '/nim/bin/nim', noInitialRun: true, noFSInit: true,
      onExit: code => { status = code; },
    }),
    getGzip(nimAssets, 'stdlib.pack.gz').then(unpack),
  ]);
  const { FS } = nim;
  FS.mkdirTree(cwd);
  FS.mkdirTree(nimCache);
  FS.mkdirTree('/nim/bin');
  const dirs = new Set();
  for (const [path, bytes] of stdlib) {
    const parent = path.slice(0, path.lastIndexOf('/'));
    if (!dirs.has(parent)) { FS.mkdirTree(parent); dirs.add(parent); }
    FS.writeFile(path, bytes);
  }
  for (const [path, bytes] of files) FS.writeFile(path, bytes);
  FS.chdir(cwd);
  FS.symlink('/ATO/input', '/dev/stdin');
  FS.open('/dev/stdin', 'r');
  for (const fd of [1, 2]) {
    const device = FS.makedev(65, fd);
    const path = fd === 1 ? '/dev/stdout' : '/dev/stderr';
    FS.registerDevice(device, {
      open(stream) { stream.seekable = false; },
      write(_stream, bytes, offset, length) {
        streams.write(fd, bytes.subarray(offset, offset + length));
        return length;
      },
    });
    FS.mkdev(path, device);
    FS.open(path, 'w');
  }
  nim.callMain(['c', '--compileOnly', '--noLinking', '--skipCfg', '--skipUserCfg',
    '--skipParentCfg', '--skipProjCfg', '--noNimblePath', '--colors:off', '--hints:off',
    '--os:linux', '--cpu:wasm32', '--cc:clang', '--threads:off', '-d:useMalloc',
    '-d:noSignalHandler', '-d:nimEmulateOverflowChecks', '--lib:/nim/lib',
    ...['deprecated/core', 'deprecated/pure', 'pure/collections', 'pure/concurrency', 'impure',
      'wrappers', 'wrappers/linenoise', 'windows', 'posix', 'js', 'pure/unidecode', 'arch', 'core', 'pure']
      .map(path => `--path:/nim/lib/${path}`),
    `--nimcache:${nimCache}`, `--out:${exe}`, ...options, source]);
  streams.flush();
  if (status === undefined) throw new Error('Nim did not report an exit status');
  if (status !== 0) return { status };
  const generated = new Map();
  let size = 0;
  for (const name of FS.readdir(nimCache).sort()) {
    if (!name.endsWith('.nim.c')) continue;
    const path = `${nimCache}/${name}`;
    size += FS.stat(path).size;
    if (generated.size === 128 || size > generatedLimit) throw new Error('Nim generated C exceeds browser limits');
    generated.set(path, FS.readFile(path));
  }
  if (!generated.size) throw new Error('Nim did not generate any C files');
  return { status, generated, nimbase: stdlib.get('/nim/lib/nimbase.h') };
}

async function compileAndRun(request, files, generated, nimbase, options, streams) {
  const [clang, linker, pack] = await Promise.all([
    getGzip(clangAssets, 'clang.wasm.gz').then(bytes => WebAssembly.compile(bytes)),
    getGzip(clangAssets, 'lld.wasm.gz').then(bytes => WebAssembly.compile(bytes)),
    getGzip(clangAssets, 'sysroot.pack.gz').then(unpack),
  ]);
  const headers = new Map(files), libs = new Map();
  for (const [path, bytes] of pack) (path.includes('/include/') ? headers : libs).set(path, bytes);
  headers.set('/nim/lib/nimbase.h', nimbase);
  const common = { cwd, directories: [cwd, nimCache, '/ATO/tmp'], env: ['TMPDIR=/ATO/tmp'], write: streams.write };
  let opt = '-O0';
  for (const flag of options) {
    if (/^(?:-d:|--define:)(?:release|danger)$/.test(flag) || flag === '--opt:speed') opt = '-O2';
    if (flag === '--opt:size') opt = '-Os';
    if (flag === '--opt:none') opt = '-O0';
  }
  const objects = [];
  let size = 0;
  for (const [path, bytes] of generated) {
    const object = `${path}.o`;
    headers.set(path, bytes);
    const compiled = await runWasi(clang, {
      ...common, files: headers,
      args: ['clang', '-cc1', '-triple', 'wasm32-unknown-wasi', '-emit-obj', opt,
        '-fgnuc-version=4.2.1', '-isysroot', '/', '-resource-dir', resource,
        '-internal-isystem', `${resource}/include`, '-internal-isystem', '/include/wasm32-wasi',
        '-internal-isystem', '/include', '-I', '/nim/lib', '-o', object, path],
    });
    headers.delete(path);
    if (compiled.code !== 0) return streams.done(compiled.code);
    const result = compiled.readFile(object);
    if (!result) throw new Error('Clang did not produce an object file');
    size += result.byteLength;
    if (size > generatedLimit) throw new Error('Nim object files exceed browser limits');
    libs.set(object, result);
    objects.push(object);
  }
  const linked = await runWasi(linker, {
    ...common, files: libs,
    args: ['wasm-ld', '-flavor', 'wasm', '--max-memory=268435456', '-z', 'stack-size=1048576',
      '-o', exe, `${library}/crt1.o`, ...objects, `${library}/libm.a`, `${library}/libc.a`,
      `${resource}/lib/wasi/libclang_rt.builtins-wasm32.a`],
  });
  if (linked.code !== 0) return streams.done(linked.code);
  streams.flush();
  const executable = linked.readFile(exe);
  if (!executable) throw new Error('Linker did not produce a WASI executable');
  files.set(exe, executable);
  const result = await runWasi(await WebAssembly.compile(executable), {
    ...common, files, stdin: request.input, args: [exe, ...request.programArguments],
  });
  streams.done(result.code);
}

self.onmessage = async ({ data: request }) => {
  self.onmessage = null;
  const streams = output();
  try {
    if (request?.language !== 'nim') throw new Error('Unexpected Nim language ID');
    const validArgs = args => Array.isArray(args) && args.every(x => typeof x === 'string' && !x.includes('\0'));
    if (!(request.code instanceof Uint8Array) || !(request.input instanceof Uint8Array) ||
        !validArgs(request.options) || !validArgs(request.programArguments)) throw new Error('Invalid Nim run request');
    let options;
    try { options = compileOptions(request.options); }
    catch (error) { streams.write(2, text.encode(`${error.message}\n`)); return streams.done(1); }
    const files = requestFiles(request);
    const { status, generated, nimbase } = await generateC(files, options, streams);
    if (status !== 0) return streams.done(status);
    await compileAndRun(request, files, generated, nimbase, options, streams);
  } catch (error) {
    streams.flush();
    self.postMessage({ type: 'error', message: String(error?.message ?? error) });
  }
};
