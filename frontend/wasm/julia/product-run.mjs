import { FileSystem, instantiate, JuliaExit } from './whisk.mjs';
import { wasmParts, vfsParts } from './payload.mjs';

const cap = 128 * 1024;
const encoder = new TextEncoder(), decoder = new TextDecoder();

function decodeBase64(encoded) {
  if (Uint8Array.fromBase64) return Uint8Array.fromBase64(encoded);
  const binary = atob(encoded), bytes = new Uint8Array(binary.length);
  for (let i = 0; i < bytes.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function byteStream(parts) {
  let index = 0;
  let reader;
  return new ReadableStream({
    async pull(controller) {
      for (;;) {
        if (!reader) {
          if (index === parts.length) { controller.close(); return; }
          const {take} = await parts[index++]();
          const gzip = decodeBase64(take());
          reader = new Blob([gzip]).stream().pipeThrough(new DecompressionStream('gzip')).getReader();
        }
        const {value, done} = await reader.read();
        if (!done) { controller.enqueue(value); return; }
        reader.releaseLock(); reader = undefined;
      }
    },
    cancel(reason) { return reader?.cancel(reason); },
  });
}

function stream(type) {
  const pending = new Uint8Array(4096);
  let written = 0, size = 0, truncated = false, nextLineFlush = 0;
  function flush() {
    if (!size) return;
    const bytes = pending.slice(0, size);
    size = 0;
    self.postMessage({type, bytes}, [bytes.buffer]);
  }
  function append(source) {
    const limit = Math.min(cap - written, source.length);
    written += limit;
    if (limit < source.length) truncated = true;
    const now = performance.now();
    const flushLine = limit && now >= nextLineFlush && source.subarray(0, limit).includes(10);
    for (let at = 0; at < limit;) {
      const n = Math.min(limit - at, pending.length - size);
      pending.set(source.subarray(at, at + n), size);
      size += n; at += n;
      if (size === pending.length) flush();
    }
    if (flushLine) { nextLineFlush = now + 16; flush(); }
  }
  return {append, flush, get truncated() { return truncated; }};
}

function juliaString(s) {
  return '"' + s.replace(/[\x00-\x1f\x7f"\\$]/g, c =>
    ['"', '\\', '$'].includes(c) ? '\\' + c : '\\x' + c.charCodeAt(0).toString(16).padStart(2, '0')) + '"';
}

async function evalText(julia, text) {
  const bytes = encoder.encode(text);
  const { malloc, free } = julia.exports;
  const address = malloc(BigInt(bytes.length));
  if (!address) throw Error('Julia cannot allocate source');
  try {
    new Uint8Array(julia.memory.buffer, Number(address), bytes.length).set(bytes);
    const start = Number(await julia.async.whisk_eval(address, BigInt(bytes.length)));
    const view = new Uint8Array(julia.memory.buffer, start, Math.min(cap + 1, julia.memory.buffer.byteLength - start));
    const end = view.indexOf(0);
    return {bytes: view.subarray(0, end === -1 ? cap + 1 : end), isError: decoder.decode(view.subarray(0, 7)) === 'ERROR: '};
  } finally { free(address); }
}

export async function runJulia({code, input, args}) {
  const out = stream('stdout'), err = stream('stderr');
  let status = 0;
  try {
    const module = await WebAssembly.compileStreaming(new Response(byteStream(wasmParts), {
      headers: {'Content-Type': 'application/wasm'},
    }));
    const files = new FileSystem();
    files.unpack(new Uint8Array(await new Response(byteStream(vfsParts)).arrayBuffer()));
    const julia = await instantiate(module, {files, output: (fd, sources) => {
      for (const source of sources) (fd === 1 ? out : err).append(source);
    }});
    files.writeFile('/ATO/code', code);
    files.writeFile('/ATO/input', input);
    files.mkdir('/ATO/context');
    files.mkdir('/ATO/home');
    const {bytes} = await evalText(julia, `empty!(ARGS); append!(ARGS, String[${args.map(juliaString).join(',')}]);
      Base.PROGRAM_FILE = "/ATO/code"; cd("/ATO/context"); ENV["HOME"] = "/ATO/home";
      Base.stdin = open("/ATO/input", "r"); nothing`);
    if (bytes.length) throw Error(`Julia context setup failed: ${decoder.decode(bytes.subarray(0, 4096))}`);
    const result = await evalText(julia, `try
      Base.include(Main, "/ATO/code")
    finally
      flush(stdout); flush(stderr); ccall(:fflush, Cint, (Ptr{Cvoid},), C_NULL)
    end; nothing`);
    if (result.isError) { status = 1; err.append(result.bytes); }
  } catch (error) {
    if (!(error instanceof JuliaExit)) { out.flush(); err.flush(); throw error; }
    status = error.code;
  }
  out.flush(); err.flush();
  self.postMessage({type: 'done', code: status, truncated: [out.truncated, err.truncated]});
}
