/* global importScripts, runWasi */
// One disposable classic Worker owns compiler, integrated linker, and guest.
importScripts("./wasi-host.js");

const assetBase = new URL("./assets/rustlang/", self.location.href);
const cwd = "/ATO/context";
const executable = "/ATO/exe";
const outputLimit = 128 * 1024;
const outputChunk = 8 * 1024;
const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", {fatal: true});

async function getAsset(name) {
  const response = await fetch(new URL(name, assetBase));
  if (!response.ok || !response.body) {
    throw new Error(`Could not load Rust asset ${name} (HTTP ${response.status})`);
  }
  return new Response(response.body.pipeThrough(new DecompressionStream("gzip")));
}

async function loadSysroot() {
  const buffer = await (await getAsset("sysroot.pack.gz")).arrayBuffer();
  const size = new DataView(buffer).getUint32(0, true);
  const entries = JSON.parse(decoder.decode(new Uint8Array(buffer, 4, size)));
  const files = new Map();
  let offset = 4 + size;
  for (const [path, length] of entries) {
    files.set(path, new Uint8Array(buffer, offset, length));
    offset += length;
  }
  if (offset !== buffer.byteLength) throw new Error("Invalid Rust sysroot size");
  return files;
}

// Deliberately keep output and linking policy under the worker's control.
// This also excludes response files, extra source files, external crates,
// and any flags that would replace the target, backend or linker.
function compileFlags(options) {
  const result = [];
  for (let i = 0; i < options.length; ++i) {
    const arg = options[i];
    const split = arg.indexOf("=");
    const key = split === -1 ? arg : arg.slice(0, split);
    if (key === "--edition" || key === "--cfg") {
      const val = split === -1 ? options[++i] : arg.slice(split + 1);
      if (typeof val === "string" && (key === "--edition"
        ? /^(?:2015|2018|2021|2024)$/.test(val)
        : /^[A-Za-z_][A-Za-z0-9_]*(?:="[^"\\\x00\r\n]*")?$/.test(val))) {
        result.push(key, val);
        continue;
      }
    } else if (arg === "-O" || /^-[ADFW][a-z][a-z0-9_-]*$/.test(arg)) {
      result.push(arg);
      continue;
    } else if (arg === "-C" || arg.startsWith("-C")) {
      const val = arg === "-C" ? options[++i] : arg.slice(2);
      if (typeof val === "string" && /^(?:opt-level=[0-3sz]|debug-assertions=(?:yes|no|on|off)|overflow-checks=(?:yes|no|on|off))$/.test(val)) {
        result.push("-C", val);
        continue;
      }
    }
    throw new Error(`Unsupported browser Rust option: ${JSON.stringify(arg).slice(0, 160)}`);
  }
  return result;
}

self.onmessage = async ({data: request}) => {
  self.onmessage = null;
  const chunks = [new Uint8Array(outputLimit), new Uint8Array(outputLimit)];
  const sizes = [0, 0], sent = [0, 0], truncated = [false, false];
  const streams = ["stdout", "stderr"];
  const send = stream => {
    if (sizes[stream] === sent[stream]) return;
    const bytes = chunks[stream].slice(sent[stream], sizes[stream]);
    sent[stream] = sizes[stream];
    self.postMessage({type: streams[stream], bytes}, [bytes.buffer]);
  };
  const write = (fd, bytes) => {
    const stream = fd - 1;
    const keep = Math.min(outputLimit - sizes[stream], bytes.length);
    if (keep < bytes.length) truncated[stream] = true;
    if (!keep) return;
    chunks[stream].set(bytes.subarray(0, keep), sizes[stream]);
    sizes[stream] += keep;
    if (!sent[stream] || sizes[stream] - sent[stream] >= outputChunk || sizes[stream] === outputLimit) {
      send(stream);
    }
  };
  const flush = () => { send(0); send(1); };
  const done = code => {
    flush();
    self.postMessage({type: "done", code, truncated});
  };
  try {
    if (request.language !== "rust") throw new Error("Unexpected Rust language ID");
    const {code, input, options, programArguments} = request;
    let flags;
    try {
      flags = compileFlags(options);
    } catch (error) {
      write(2, encoder.encode(`${error.message}\n`));
      return done(1);
    }
    const [rustc, sysroot] = await Promise.all([
      WebAssembly.compileStreaming(getAsset("rustc.wasm.gz").then(response =>
        new Response(response.body, {headers: {"Content-Type": "application/wasm"}}))),
      loadSysroot(),
    ]);
    const userFiles = new Map([["/ATO/code", code], ["/ATO/input", input]]);
    for (const [path, bytes] of userFiles) sysroot.set(path, bytes);
    const common = {cwd, directories: ["/ATO/tmp"], write};
    let compiled;
    try {
      compiled = await runWasi(rustc, {
        ...common, files: sysroot,
        env: ["CLIF2WASM_OBJECT=1", "TMPDIR=/ATO/tmp", "CARGO_HOME=/ATO/tmp"],
        args: ["rustc", "--sysroot", "/sysroot", "--target", "wasm32-wasip1",
          "-Zunstable-options", "-Cpanic=abort", ...flags, "/ATO/code", "-o", executable],
      });
    } catch (error) {
      // This compiler build can abort after emitting a normal rustc diagnostic.
      if (!(error instanceof WebAssembly.RuntimeError)) throw error;
      if (!sizes[1]) write(2, encoder.encode(`Rust compiler trapped: ${error.message}\n`));
      return done(1);
    }
    // As with other browser compiler ports, do not attempt to run after a compilation error.
    if (compiled.code !== 0) return done(compiled.code);
    const linked = compiled.readFile(executable);
    if (!linked) throw new Error("Rust compiler did not produce an executable");
    // The guest gets a fresh filesystem, not compiler state or the sysroot.
    const program = await WebAssembly.compile(linked);
    let result;
    try {
      result = await runWasi(program, {
        ...common, files: userFiles, stdin: input, args: [executable, ...programArguments],
        env: ["TMPDIR=/ATO/tmp", "CARGO_HOME=/ATO/tmp"],
      });
    } catch (error) {
      if (!(error instanceof WebAssembly.RuntimeError)) throw error;
      write(2, encoder.encode(`Rust program trapped: ${error.message}\n`));
      return done(1);
    }
    return done(result.code);
  } catch (error) {
    flush();
    self.postMessage({type: "error", message: error instanceof Error ? error.message : String(error)});
  }
};
