// Private proof only. The Worker receives local asset buffers, never URLs, and is
// served with connect-src 'none'. Submitted source arrives after the ready barrier.
import { FileSystem, instantiate, JuliaExit } from './modern-locked-loader.mjs';

const cap = 128 * 1024;
const output = [null, new Uint8Array(cap), new Uint8Array(cap)];
const written = [0, 0, 0], truncated = [false, false];
let files, julia, phase = 'boot', cancellationMarker = false;
const encoder = new TextEncoder(), decoder = new TextDecoder();
function collect(fd, sources) {
  for (const source of sources) {
    const count = Math.min(cap - written[fd], source.length);
    output[fd].set(source.subarray(0, count), written[fd]);
    written[fd] += count;
    if (count < source.length) truncated[fd - 1] = true;
  }
  if (fd === 1 && cancellationMarker && written[1] >= 22) {
    cancellationMarker = false;
    postMessage({type: 'running', marker: decoder.decode(output[1].subarray(0, 22)) === 'infinite-loop-sentinel'});
  }
}
async function inflatedStream(parts, format) {
  return new Blob(parts).stream().pipeThrough(new DecompressionStream(format));
}
async function evalText(text) {
  const bytes = encoder.encode(text);
  const { malloc, free } = julia.exports;
  const address = malloc(BigInt(bytes.length));
  if (!address) throw Error('cannot allocate source');
  try {
    new Uint8Array(julia.memory.buffer, Number(address), bytes.length).set(bytes);
    const result = await julia.async.whisk_eval(address, BigInt(bytes.length));
    const start = Number(result);
    const view = new Uint8Array(julia.memory.buffer, start, Math.min(cap + 1, julia.memory.buffer.byteLength - start));
    const end = view.indexOf(0);
    return decoder.decode(view.subarray(0, end === -1 ? cap : end));
  } finally { free(address); }
}
function juliaString(s) {
  // Julia's string syntax differs from JSON (interpolation, NUL, and controls).
  return '"' + s.replace(/[\x00-\x1f\x7f"\\$]/g, c =>
    ['"', '\\', '$'].includes(c) ? '\\' + c : '\\x' + c.charCodeAt(0).toString(16).padStart(2, '0')) + '"';
}
self.onmessage = async ({ data }) => {
  try {
    if (phase === 'boot' && data.type === 'boot') {
      phase = 'loading';
      const module = await WebAssembly.compileStreaming(new Response(await inflatedStream(data.wasm, 'gzip'), {
        headers: { 'content-type': 'application/wasm' },
      }));
      files = new FileSystem();
      files.unpack(new Uint8Array(await new Response(await inflatedStream(data.files, 'gzip')).arrayBuffer()));
      const snapshot = {
        size: data.made.size, made: data.made.made,
        memory: (async function* () {
          for (const part of data.memory) yield* await inflatedStream([part], 'deflate');
        })(),
      };
      let loopbackDenied = false;
      try { await fetch('/guest-network-canary'); } catch { loopbackDenied = true; }
      if (!loopbackDenied) throw Error('Worker unexpectedly has same-origin fetch');
      julia = await instantiate(module, { files, output: collect, snapshot });
      phase = 'ready';
      postMessage({type: 'ready', imports: WebAssembly.Module.imports(module).map(({module, name}) => module + '.' + name), loopbackDenied});
      return;
    }
    if (phase !== 'ready' || data.type !== 'run') throw Error('unexpected Worker request');
    phase = 'running';
    cancellationMarker = data.expectMarker;
    files.writeFile('/ATO/code', data.code);
    files.writeFile('/ATO/input', data.input);
    files.mkdir('/ATO/context');
    files.mkdir('/ATO/home');
    let status = 0, compiledBeforeSource;
    const prelude = `empty!(ARGS); append!(ARGS, String[${data.args.map(juliaString).join(',')}]);
    Base.PROGRAM_FILE = "/ATO/code"; cd("/ATO/context"); ENV["HOME"] = "/ATO/home";
    Base.stdin = open("/ATO/input", "r"); nothing`;
    try {
      const setup = await evalText(prelude);
      if (setup) throw Error(`Julia test prelude failed: ${setup}`);
      compiledBeforeSource = julia.compiledModules();
      const text = await evalText(`try
        Base.include(Main, "/ATO/code")
      finally
        flush(stdout); flush(stderr); ccall(:fflush, Cint, (Ptr{Cvoid},), C_NULL)
      end; nothing`);
      if (text.startsWith('ERROR: ')) { status = 1; collect(2, [encoder.encode(text)]); }
    } catch (error) {
      if (!(error instanceof JuliaExit)) throw error;
      status = error.code;
    }
    const stdout = output[1].slice(0, written[1]), stderr = output[2].slice(0, written[2]);
    phase = 'done';
    postMessage({type: 'done', status, stdout, stderr, truncated, compiledModules: julia.compiledModules() - compiledBeforeSource}, [stdout.buffer, stderr.buffer]);
  } catch (error) {
    phase = 'failed';
    postMessage({type: 'error', message: error.stack || String(error)});
  }
};
