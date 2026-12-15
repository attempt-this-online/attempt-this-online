/* global importScripts, runWasi */
importScripts('./wasi-host.js');
const assetBase = new URL('./assets/crystal/', self.location.href);
const libraries = ["lib/eh/libc++abi.a", "lib/eh/libunwind.a", "lib/libc.a", "lib/libclang_rt.builtins.a", "lib/libpcre2-8.a", "lib/libwasi-emulated-getpid.a", "lib/libwasi-emulated-mman.a", "lib/libwasi-emulated-process-clocks.a", "lib/libwasi-emulated-signal.a"];
const encoder = new TextEncoder();
const outputLimit = 128 * 1024, outputChunk = 8192, outputTypes = ['stdout', 'stderr'];
async function asset(name) {
  const r = await fetch(new URL(name + '.gz', assetBase));
  if (!r.ok) throw Error(`Missing Crystal asset ${name} (${r.status})`);
  return new Uint8Array(await new Response(r.body.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer());
}
self.onmessage = async ({data: request}) => {
  self.onmessage = null;
  const chunks = [new Uint8Array(outputLimit), new Uint8Array(outputLimit)];
  const sizes = [0, 0];
  const sent = [0, 0];
  const truncated = [false, false];
  const send = (stream) => {
    if (sizes[stream] === sent[stream]) return;
    const bytes = chunks[stream].slice(sent[stream], sizes[stream]);
    sent[stream] = sizes[stream];
    self.postMessage({type: outputTypes[stream], bytes}, [bytes.buffer]);
  };
  const write = (fd, bytes) => {
    const stream = fd - 1;
    const keep = Math.min(outputLimit - sizes[stream], bytes.length);
    if (keep < bytes.length) truncated[stream] = true;
    if (!keep) return;
    chunks[stream].set(bytes.subarray(0, keep), sizes[stream]);
    sizes[stream] += keep;
    // Emit first output immediately, then bound message count for one-byte writes.
    if (!sent[stream] || sizes[stream] - sent[stream] >= outputChunk || sizes[stream] === outputLimit) {
      send(stream);
    }
  };
  const flush = () => { send(0); send(1); };
  const done = (code) => {
    flush();
    self.postMessage({type: "done", code, truncated});
  };
  try {
    if (request.language !== 'crystal') throw Error('Unexpected Crystal language');
    const {code, input, options, programArguments} = request;
    if (options.some(s => !/^-D[A-Za-z][A-Za-z0-9_]*$/.test(s))) {
      write(2, encoder.encode('Browser Crystal supports only -Dname compiler options.\n'));
      return done(1);
    }
    const [compiler, linker, stdlib] = await Promise.all([
      asset('compiler.wasm').then(b => WebAssembly.compile(b)),
      asset('lld.wasm').then(b => WebAssembly.compile(b)),
      asset('stdlib.json').then(b => JSON.parse(new TextDecoder().decode(b))),
    ]);
    const files = new Map(Object.entries(stdlib).map(([k,v]) => ['/src/'+k, encoder.encode(v)]));
    files.set('/main.cr', code);
    const compiled = await runWasi(compiler, {files, env: ['CRYSTAL_PATH=/src'],
      // Cross-compile mode writes a native shell link line to stdout. We link explicitly below.
      write: (fd, bytes) => { if (fd === 2) write(fd, bytes); },
      args: ['crystal','build','--no-color','--cross-compile','--target=wasm32-unknown-wasi',
        '-Di_know_what_im_doing','-Dwithout_playground','-Dwithout_docs','-Dwithout_interpreter',
        '-Duse_pcre2','-Dwithout_mt',...options,'-o','out.o.wasm','main.cr']});
    if (compiled.code) return done(compiled.code);
    const object = compiled.readFile('/out.o.wasm');
    if (!object) throw Error('Crystal did not emit an object');
    const linkFiles = new Map(await Promise.all(libraries.map(async k => ['/'+k, await asset(k)])));
    linkFiles.set('/out.o.wasm',object);
    const linked = await runWasi(linker, {files:linkFiles, write, args:['wasm-ld','-m','wasm32',
      '--max-memory=268435456','-L/lib/eh','-L/lib','out.o.wasm','-lpcre2-8','-lc++abi','-lunwind',
      '-lwasi-emulated-signal','-lwasi-emulated-mman','-lwasi-emulated-getpid',
      '-lwasi-emulated-process-clocks','-lc','lib/libclang_rt.builtins.a','-o','out.wasm']});
    if (linked.code) return done(linked.code);
    const exe = linked.readFile('/out.wasm');
    if (!exe) throw Error('wasm-ld did not emit executable');
    const result = await runWasi(await WebAssembly.compile(exe), {write, stdin:input,
      args:['/ATO/exe',...programArguments], cwd:'/ATO/context',
      files:new Map([['/ATO/code',code],['/ATO/input',input]])});
    done(result.code);
  } catch (error) {
    write(2, encoder.encode(`Crystal: ${error.message || error}\n`));
    done(1);
  }
};
