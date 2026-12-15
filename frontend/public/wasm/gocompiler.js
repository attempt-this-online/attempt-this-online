/* global importScripts, prepareWasi */
// Official Go compiler and linker, built for WASI. This Worker is disposable;
// the caller owns the deadline and can terminate any pipeline stage.
importScripts("./wasi-host.js");

const assetBase = new URL("./assets/gocompiler/", self.location.href);
const cwd = "/ATO/context";
const empty = new Uint8Array();
const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", {fatal: true});
const outputLimit = 128 * 1024;
const outputChunk = 8 * 1024;

async function getAsset(name) {
  const response = await fetch(new URL(name, assetBase));
  if (!response.ok || !response.body) {
    throw new Error(`Could not load Go asset ${name} (HTTP ${response.status})`);
  }
  return new Response(response.body.pipeThrough(new DecompressionStream("gzip"))).arrayBuffer();
}

// The Go linker emits one wasm32 memory with no maximum. Add a limit to its
// memory section without touching any code or data. Reject layout changes
// rather than accidentally running a module without the expected ceiling.
function compileGo(binary, maxMiB) {
  const bytes = binary instanceof Uint8Array ? binary : new Uint8Array(binary);
  let offset = 8;
  function readULEB() {
    let value = 0;
    for (let shift = 0; shift <= 28 && offset < bytes.length; shift += 7) {
      const byte = bytes[offset++];
      value += (byte & 127) * 2 ** shift;
      if (!(byte & 128) && value <= 0xffffffff) return value;
    }
    throw new Error("Invalid Go Wasm section encoding");
  }
  function uleb(value) {
    const result = [];
    while (value >= 128) { result.push((value & 127) | 128); value >>>= 7; }
    return [...result, value];
  }
  while (offset < bytes.length) {
    const start = offset;
    const id = bytes[offset++];
    const length = readULEB();
    const end = offset + length;
    if (end > bytes.length) break;
    if (id === 5) {
      if (readULEB() !== 1 || readULEB() !== 0) break;
      const initialPages = readULEB();
      const maxPages = maxMiB * 16; // 64 KiB Wasm pages.
      if (offset !== end || initialPages > maxPages) break;
      const section = [1, 1, ...uleb(initialPages), ...uleb(maxPages)];
      const header = [5, ...uleb(section.length), ...section];
      const limited = new Uint8Array(start + header.length + bytes.length - end);
      limited.set(bytes.subarray(0, start));
      limited.set(header, start);
      limited.set(bytes.subarray(end), start + header.length);
      return WebAssembly.compile(limited);
    }
    offset = end;
  }
  throw new Error("Unsupported Go Wasm memory layout or initial memory size");
}

function loadArchives(buffer) {
  const size = new DataView(buffer).getUint32(0, true);
  const entries = JSON.parse(decoder.decode(new Uint8Array(buffer, 4, size)));
  const files = new Map();
  const config = [];
  let offset = 4 + size;
  for (const [name, length] of entries) {
    const path = `/pkg/${name}.a`;
    files.set(path, new Uint8Array(buffer, offset, length));
    config.push(`packagefile ${name}=${path}\n`);
    offset += length;
  }
  if (offset !== buffer.byteLength) throw new Error("Invalid Go archive pack size");
  files.set("/ATO/importcfg", encoder.encode(config.join("")));
  return files;
}

// Go's scheduler and GC poll WASI clocks, even for programs without explicit
// timers. This bridge waits inside the disposable Worker; the main thread can
// terminate it. FD polling is not supported (there are no host sockets).
const sleepWord = typeof SharedArrayBuffer === "function" ? new Int32Array(new SharedArrayBuffer(4)) : null;

async function runGo(module, options) {
  const command = prepareWasi(module, options);
  const wasi = command.imports.wasi_snapshot_preview1;
  let instance;
  if (Object.hasOwn(wasi, "poll_oneoff")) {
    wasi.poll_oneoff = (input, output, count, result) => {
      const memory = instance.exports.memory.buffer;
      input >>>= 0; output >>>= 0; count >>>= 0; result >>>= 0;
      if (!count || count > 1024) return 28; // EINVAL
      if (input + count * 48 > memory.byteLength || output + count * 32 > memory.byteLength ||
          result + 4 > memory.byteLength) return 21; // EFAULT
      const view = new DataView(memory);
      const real = Date.now(), monotonic = performance.now();
      const subscriptions = [];
      let earliest = Infinity;
      for (let i = 0; i < count; ++i) {
        const address = input + 48 * i;
        const user = view.getBigUint64(address, true);
        const type = view.getUint8(address + 8);
        let deadline = monotonic;
        let errno = 0;
        if (type === 0) {
          const clock = view.getUint32(address + 16, true);
          const nanoseconds = view.getBigUint64(address + 24, true);
          const flags = view.getUint16(address + 40, true);
          if (clock > 1 || flags > 1) errno = 28;
          else deadline += Number(nanoseconds) / 1e6 - (flags ? (clock === 0 ? real : monotonic) : 0);
        } else if (type === 1 || type === 2) errno = 58; // ENOTSUP
        else return 28;
        earliest = Math.min(earliest, deadline);
        subscriptions.push({user, type, errno, deadline});
      }
      let now = performance.now();
      while (now < earliest) {
        if (sleepWord) Atomics.wait(sleepWord, 0, 0, earliest - now);
        now = performance.now();
      }
      let events = 0;
      for (const {user, type, errno, deadline} of subscriptions) {
        if (deadline > now) continue;
        const address = output + 32 * events++;
        new Uint8Array(memory, address, 32).fill(0);
        view.setBigUint64(address, user, true);
        view.setUint16(address + 8, errno, true);
        view.setUint8(address + 10, type);
      }
      view.setUint32(result, events, true);
      return 0;
    };
  }
  instance = await WebAssembly.instantiate(module, command.imports);
  return command.start(instance);
}

function parseOptions(options) {
  const compile = [];
  for (const option of options) {
    if (option === "-trimpath" || option === "-trimpath=true") {
      compile.push("-trimpath=/ATO");
    } else if (option.startsWith("-gcflags=")) {
      const flags = option.slice("-gcflags=".length).trim().split(/\s+/);
      if (!flags.every(flag => ["-N", "-l", "-B", "-e", "-m", "-m=2"].includes(flag))) {
        throw new Error(`Unsupported browser Go compiler flags: ${JSON.stringify(option).slice(0, 100)}`);
      }
      compile.push(...flags);
    } else {
      throw new Error(`Unsupported browser Go option: ${JSON.stringify(option).slice(0, 100)}`);
    }
  }
  return compile;
}

self.onmessage = async ({data: request}) => {
  self.onmessage = null;
  const output = [1, 2].map(() => ({buffer: new Uint8Array(outputLimit), length: 0, sent: 0, truncated: false}));
  function send(index) {
    const stream = output[index];
    if (stream.sent === stream.length) return;
    const bytes = stream.buffer.slice(stream.sent, stream.length);
    stream.sent = stream.length;
    self.postMessage({type: index === 0 ? "stdout" : "stderr", bytes}, [bytes.buffer]);
  }
  function write(fd, bytes) {
    const index = fd - 1;
    const stream = output[index];
    const count = Math.min(outputLimit - stream.length, bytes.length);
    if (count < bytes.length) stream.truncated = true;
    if (!count) return;
    stream.buffer.set(bytes.subarray(0, count), stream.length);
    stream.length += count;
    if (!stream.sent || stream.length - stream.sent >= outputChunk || stream.length === outputLimit) {
      send(index);
    }
  }
  const flush = () => { send(0); send(1); };
  const done = (code) => {
    flush();
    self.postMessage({type: "done", code, truncated: output.map(stream => stream.truncated)});
  };
  try {
    if (request.language !== "go") throw new Error("Unexpected Go language ID");
    const {code, input, options, programArguments} = request;
    let flags;
    try {
      flags = parseOptions(options);
    } catch (error) {
      write(2, encoder.encode(`${error.message}\n`));
      return done(1);
    }
    const [compiler, linker, files] = await Promise.all([
      getAsset("compile.wasm.gz").then(bytes => compileGo(bytes, 512)),
      getAsset("link.wasm.gz").then(bytes => compileGo(bytes, 512)),
      getAsset("stdlib.pack.gz").then(loadArchives),
    ]);
    files.set("/ATO/code.go", code);
    const common = {cwd, directories: [cwd, "/ATO/tmp"], env: [`PWD=${cwd}`, "TMPDIR=/ATO/tmp"]};
    const tools = {...common, stdin: empty, files, write: (_fd, bytes) => write(2, bytes)};
    const compiled = await runGo(compiler, {
      ...tools, args: ["compile", "-p", "main", "-complete", "-pack", "-importcfg", "/ATO/importcfg",
        ...flags, "-o", "/ATO/main.a", "/ATO/code.go"],
    });
    if (compiled.code !== 0) return done(1);
    const object = compiled.readFile("/ATO/main.a");
    if (!object) throw new Error("Go compiler did not produce an archive");
    files.delete("/ATO/code.go");
    files.set("/ATO/main.a", object);
    const linked = await runGo(linker, {
      ...tools, args: ["link", "-buildmode=exe", "-linkmode=internal", "-s", "-w",
        "-importcfg", "/ATO/importcfg", "-o", "/ATO/exe", "/ATO/main.a"],
    });
    if (linked.code !== 0) return done(1);
    const executable = linked.readFile("/ATO/exe");
    if (!executable) throw new Error("Go linker did not produce a WASI executable");
    files.clear();
    flush();
    const guest = await compileGo(executable, 256);
    const result = await runGo(guest, {
      ...common, stdin: input, args: ["/ATO/exe", ...programArguments], write,
      files: new Map([["/ATO/code", code], ["/ATO/code.go", code], ["/ATO/input", input]]),
    });
    // The ATO Go runner wraps go run, which maps non-zero child status to 1.
    if (result.code !== 0) write(2, encoder.encode(`exit status ${result.code}\n`));
    done(result.code === 0 ? 0 : 1);
  } catch (error) {
    flush();
    self.postMessage({type: "error", message: String(error?.message ?? error)});
  }
};
