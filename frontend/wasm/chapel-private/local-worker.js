/* global importScripts, runWasi, createCompiler */
// Private single-locale compiler profile. Only use fixed staged assets.
const chapelRoot = new URL('assets/chapel-private/', self.location.href);
const chapelAsset = name => new URL(name, chapelRoot).href;
importScripts('wasi-host.js');
const enc = new TextEncoder();
const dec = new TextDecoder();
const cap = 128 * 1024;
const streams = ['stdout', 'stderr'];
const buffers = streams.map(() => new Uint8Array(cap));
const lengths = [0, 0];
const sent = [0, 0];
const truncated = [false, false];
const diagnostics = [];
let diagnosticBytes = 0;
function diag(message) {
  const remaining = cap - diagnosticBytes;
  if (remaining <= 0) return;
  const bytes = enc.encode(String(message)).subarray(0, remaining);
  diagnosticBytes += bytes.length;
  diagnostics.push(dec.decode(bytes));
}
function flush(index) {
  if (lengths[index] === sent[index]) return;
  const bytes = buffers[index].slice(sent[index], lengths[index]);
  sent[index] = lengths[index];
  postMessage({type: streams[index], bytes}, [bytes.buffer]);
}
function write(fd, bytes) {
  const index = fd - 1;
  const n = Math.min(cap - lengths[index], bytes.length);
  if (n < bytes.length) truncated[index] = true;
  buffers[index].set(bytes.subarray(0, n), lengths[index]);
  lengths[index] += n;
  if (!sent[index] || lengths[index] - sent[index] >= 8192) flush(index);
}
function putByte(index, byte) {
  if (typeof byte !== 'number') return;
  if (lengths[index] === cap) { truncated[index] = true; return; }
  buffers[index][lengths[index]++] = byte;
  if (!sent[index] || lengths[index] - sent[index] >= 8192) flush(index);
}
let finished = false;
function done(code, phase) {
  if (finished) return;
  finished = true;
  flush(0); flush(1);
  postMessage({type:'done', code, phase, truncated, diagnostics});
}
async function response(name) {
  const r = await fetch(chapelAsset(name));
  if (!r.ok) throw Error(`${name}: HTTP ${r.status}`);
  return r;
}
async function gunzip(name) {
  const r = await response(name);
  return new Response(r.body.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
}
function unpack(bytes) {
  const n = new DataView(bytes).getUint32(0, true);
  const entries = JSON.parse(dec.decode(new Uint8Array(bytes, 4, n)));
  let at = 4 + n;
  const files = new Map();
  for (const [path, len] of entries) { files.set(path, new Uint8Array(bytes, at, len)); at += len; }
  if (at !== bytes.byteLength) throw Error('Invalid Chapel asset pack');
  return files;
}
async function emit(code) {
  importScripts(chapelAsset('package-hook.js'), chapelAsset('compiler/package.js'));
  const startCompiler = await self.prepareChapelPackage(self.chapelPackageChunks);
  importScripts(chapelAsset('compiler/emit-gate.js'));
  return new Promise((resolve, reject) => {
    startCompiler(createCompiler, {
      locateFile: name => chapelAsset(`compiler/${name}`),
      arguments: ['--home', '/chpl', '--no-compiler-driver', '--stop-after-pass', 'codegen',
        '--savec', '/generated', '/ATO/code.chpl'],
      preRun: [m => { m.FS.mkdir('/ATO'); m.FS.writeFile('/ATO/code.chpl', code); }],
      print: s => write(1, enc.encode(`${s}\n`)),
      printErr: s => write(2, enc.encode(`${s}\n`)),
      onExit: status => { if (status !== 0) resolve({status}); },
    }).then(m => {
      let total = 0;
      const files = new Map();
      for (const name of m.FS.readdir('/generated').filter(n => /\.(c|h)$/.test(n))) {
        const path = `/generated/${name}`;
        total += m.FS.stat(path).size;
        if (total > 24 * 1024 * 1024) throw Error('Chapel generated C size limit exceeded');
        files.set(path, m.FS.readFile(path));
      }
      if (!files.has('/generated/_main.c')) throw Error('Chapel did not emit _main.c');
      resolve({status:0, files});
    }).catch(reject);
  });
}
async function compileAndLink(emitted) {
  const [cc, ld, headers, libraries, args] = await Promise.all([
    gunzip('clang.wasm.gz').then(WebAssembly.compile), gunzip('lld.wasm.gz').then(WebAssembly.compile),
    gunzip('headers.pack.gz').then(unpack), gunzip('libraries.pack.gz').then(unpack),
    response('args.json').then(r=>r.json()),
  ]);
  for (const [file, bytes] of emitted) headers.set(file, bytes);
  const common = {cwd:'/generated', directories: ['/generated'], stdin: new Uint8Array(), write};
  const compiled = await runWasi(cc, {...common, files:headers, args:args.cc});
  if (compiled.code !== 0) return done(compiled.code, 'clang');
  const object = compiled.readFile('/generated/_main.o');
  if (!object) throw Error('Clang did not produce _main.o');
  libraries.set('/generated/_main.o', object);
  const linked = await runWasi(ld, {...common, files:libraries, args:args.ld});
  if (linked.code !== 0) return done(linked.code, 'lld');
  const raw = linked.readFile('/generated/raw.wasm');
  if (!raw) throw Error('LLD did not produce raw.wasm');
  return raw;
}
async function finalizeAndRun(raw, programArguments, input) {
  const {default:b} = await import(chapelAsset('binaryen.mjs'));
  const module = b.readBinary(raw);
  let bytes;
  try {
    b.setPassArgument('legalize-js-interface-exported-helpers','1');
    module.runPasses(['generate-dyncalls','legalize-js-interface','fpcast-emu']);
    if (!module.validate()) throw Error('Binaryen rejected finalized target');
    bytes = module.emitBinary();
  } finally { module.dispose(); }
  const target = await WebAssembly.compile(bytes);
  function instantiateWasm(importObject, receive) {
    const kinds = {memory:WebAssembly.Memory, table:WebAssembly.Table, global:WebAssembly.Global, tag:WebAssembly.Tag};
    const missing = WebAssembly.Module.imports(target).filter(({module,name,kind}) => {
      const entries = importObject[module];
      if (!entries || !Object.hasOwn(entries,name)) return true;
      const value = entries[name];
      return kind === 'function' ? typeof value !== 'function' : !kinds[kind] || !(value instanceof kinds[kind]);
    });
    if (missing.length) {
      const list = missing.map(({module,name,kind}) => `${module}.${name}:${kind}`);
      write(2, enc.encode(`Unsupported Chapel browser runtime imports: ${list.join(', ')}\n`));
      done(1, 'runtime-profile');
      return {};
    }
    WebAssembly.instantiate(target,importObject).then(
      instance=>receive(instance,target), e=>{ diag(e); done(1,'runtime'); },
    );
    return {};
  }
  let i = 0;
  self.Module = {instantiateWasm, mainScriptUrlOrBlob:chapelAsset('runtime-glue.js'),
    thisProgram:'/ATO/exe', arguments:programArguments,
    stdin:()=>i<input.length?input[i++]:null, stdout:b=>putByte(0,b), stderr:b=>putByte(1,b),
    printErr:diag,
    onAbort:s=>{ diag(s); done(1,'runtime'); },
    onExit:code=>done(code,'program')};
  importScripts(chapelAsset('runtime-glue.js'));
}
self.onmessage = async ({data:req}) => {
  self.onmessage = null; // one run only; caller cancels by terminating the worker
  try {
    const {language, code, input, options, programArguments} = req;
    if (language !== 'chapel' || !(code instanceof Uint8Array) || !(input instanceof Uint8Array)
      || !Array.isArray(options) || !Array.isArray(programArguments)) throw Error('Invalid Chapel Worker request');
    if (options.length) { write(2, enc.encode('Chapel browser compiler options are not supported\n')); return done(1,'options'); }
    if (code.length > 256*1024 || input.length > 1024*1024 || code.includes(0)) throw Error('Chapel source/input size or format limit exceeded');
    if (programArguments.length > 256 || programArguments.some(s => typeof s !== 'string' || s.includes('\0'))
      || programArguments.reduce((n,s)=>n+enc.encode(s).length,0)>32768) throw Error('Invalid Chapel program arguments');
    if (!self.crossOriginIsolated) throw Error('Chapel browser runtime requires COOP/COEP');
    const result = await emit(code);
    if (result.status !== 0) return done(result.status,'chapel');
    const raw = await compileAndLink(result.files);
    if (raw) await finalizeAndRun(raw,programArguments,input);
  } catch (e) {
    flush(0); flush(1);
    postMessage({type:'error', message:String(e?.message || e), diagnostics});
  }
};
