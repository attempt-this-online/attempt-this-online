/* global importScripts, runWasi */
importScripts("./wasi-host.js");

const assetBase = new URL("./assets/zig/", self.location.href);
const cwd = "/ATO/context";
const outputLimit = 128 * 1024;
const chunkSize = 8 * 1024;
const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", {fatal: true});

async function asset(name) {
  const response = await fetch(new URL(name, assetBase));
  if (!response.ok || !response.body) {
    throw new Error(`Could not load Zig asset ${name} (HTTP ${response.status})`);
  }
  return new Response(response.body.pipeThrough(new DecompressionStream("gzip"))).arrayBuffer();
}

function unpackLibrary(buffer) {
  const indexSize = new DataView(buffer).getUint32(0, true);
  const entries = JSON.parse(decoder.decode(new Uint8Array(buffer, 4, indexSize)));
  const files = new Map();
  let offset = indexSize + 4;
  for (const [path, size] of entries) {
    files.set(path, new Uint8Array(buffer, offset, size));
    offset += size;
  }
  if (offset !== buffer.byteLength) throw new Error("Invalid Zig library size");
  return files;
}

self.onmessage = async ({data: request}) => {
  self.onmessage = null;
  const output = [0, 1].map(() => ({body: new Uint8Array(outputLimit), length: 0, sent: 0, truncated: false}));
  function send(index) {
    const stream = output[index];
    if (stream.length === stream.sent) return;
    const bytes = stream.body.slice(stream.sent, stream.length);
    stream.sent = stream.length;
    self.postMessage({type: index ? "stderr" : "stdout", bytes}, [bytes.buffer]);
  }
  function write(fd, bytes) {
    const index = fd - 1;
    const stream = output[index];
    const keep = Math.min(outputLimit - stream.length, bytes.length);
    stream.truncated ||= keep < bytes.length;
    if (!keep) return;
    stream.body.set(bytes.subarray(0, keep), stream.length);
    stream.length += keep;
    if (!stream.sent || stream.length - stream.sent >= chunkSize || stream.length === outputLimit) send(index);
  }
  const flush = () => { send(0); send(1); };
  function done(code) {
    flush();
    self.postMessage({type: "done", code, truncated: output.map(stream => stream.truncated)});
  }
  try {
    if (request.language !== "zig") throw new Error("Unexpected Zig language ID");
    const {code, input, options, programArguments} = request;
    const unsupported = options.findIndex(option => !["-ODebug", "-OReleaseSafe", "-OReleaseFast", "-OReleaseSmall"].includes(option));
    if (unsupported !== -1) {
      write(2, encoder.encode(`Unsupported browser Zig option: ${JSON.stringify(options[unsupported]).slice(0, 160)}\n`));
      return done(1);
    }
    const [compiler, lib] = await Promise.all([
      asset("zig.wasm.gz").then(bytes => WebAssembly.compile(bytes)),
      asset("lib.pack.gz").then(unpackLibrary),
    ]);
    const baseFiles = new Map([["/ATO/code", code], ["/ATO/code.zig", code], ["/ATO/input", input]]);
    const common = {cwd, directories: [cwd, "/ATO/home"], env: ["HOME=/ATO/home"], write};
    const compiled = await runWasi(compiler, {
      ...common, files: new Map([...lib, ...baseFiles]), directories: [...common.directories, "/cache"],
      args: ["zig", "build-exe", "/ATO/code.zig", "-target", "wasm32-wasi", "-fno-llvm", "-fno-lld",
        "-fno-entry", "-fstrip", "-fno-sanitize-c", "--max-memory=268435456", "-femit-bin=/ATO/exe.wasm", "--zig-lib-dir", "/lib",
        "--cache-dir", "/cache/local", "--global-cache-dir", "/cache/global", ...options],
    });
    if (compiled.code !== 0) return done(compiled.code);
    const binary = compiled.readFile("/ATO/exe.wasm");
    if (!binary) throw new Error("Zig did not produce an executable");
    baseFiles.set("/ATO/exe", binary);
    flush();
    try {
      const program = await WebAssembly.compile(binary);
      const status = await runWasi(program, {...common, stdin: input, files: baseFiles,
        args: ["/ATO/exe", ...programArguments]});
      return done(status.code);
    } catch (error) {
      if (!(error instanceof WebAssembly.RuntimeError)) throw error;
      write(2, encoder.encode(`Zig program trapped: ${error.message}\n`));
      return done(1);
    }
  } catch (error) {
    flush();
    self.postMessage({type: "error", message: String(error.message || error)});
  }
};
