/* global importScripts, runWasi, createGccCc1Obj, createGccCc1ObjPlus */
// Local GNU Objective-C dispatch test; not a catalog worker.
// One disposable classic Worker owns compilation, linking and program execution.
const flavor = self.location.pathname.split('/').pop();
const objcPlus = flavor === 'objcpp-wasi.js';
const frontend = objcPlus ? 'cc1objplus' : flavor === 'baseline-wasi.js' ? 'baseline' : 'cc1obj';
importScripts('./wasi-host.js', `./assets/gcc/${frontend}.js`);
const createCompiler = objcPlus ? createGccCc1ObjPlus : createGccCc1Obj;
const sourcePath = objcPlus ? '/ATO/code.mm' : '/ATO/code.m';

const assetBase = new URL("./assets/gcc/", self.location.href);
const outputLimit = 128 * 1024;
const outputChunk = 8 * 1024;
const outputTypes = ["stdout", "stderr"];
const cwd = "/ATO/context";
const targetLibrary = "/lib/wasm32-wasi/";
const resourceDir = "/lib/clang/22";
const runtimeBuiltins = `${resourceDir}/lib/wasi/libclang_rt.builtins-wasm32.a`;
const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", {fatal: true});

async function getAsset(name) {
  const response = await fetch(new URL(name, assetBase));
  if (!response.ok || !response.body) {
    throw new Error(`Could not load GCC asset ${name} (HTTP ${response.status})`);
  }
  return new Response(response.body.pipeThrough(new DecompressionStream("gzip"))).arrayBuffer();
}

function unpackSysroot(buffer) {
  const size = new DataView(buffer).getUint32(0, true);
  const entries = JSON.parse(decoder.decode(new Uint8Array(buffer, 4, size)));
  const headers = new Map();
  const libraries = new Map();
  let offset = 4 + size;
  for (const [path, length] of entries) {
    const files = path.includes("/include/") ? headers : libraries;
    files.set(path, new Uint8Array(buffer, offset, length));
    offset += length;
  }
  if (offset !== buffer.byteLength) throw new Error("Invalid GCC sysroot size");
  return {headers, libraries};
}

// Pass a small validated subset directly to GCC's cc1 interface. General
// clang driver flags (other targets, driver subprocesses, output paths,
// response files, plugins and arbitrary linker options) are not supported.
function compileFlags(options) {
  const flags = [];
  const macro = /^[A-Za-z_][A-Za-z_0-9]*(?:\([^\x00\r\n]*\))?(?:=[^\x00\r\n]*)?$/;
  const undef = /^[A-Za-z_][A-Za-z_0-9]*$/;
  for (let i = 0; i < options.length; ++i) {
    const arg = options[i];
    if (/^-(?:O(?:[0-3sz]|fast)?|std=(?:c|gnu)(?:89|90|99|11|17|18|23|2x|2y)|w|pedantic(?:-errors)?|W[A-Za-z][A-Za-z0-9-]*(?:=[A-Za-z0-9-]+)?|fno-(?:builtin|signed-char)|f(?:no-)?common)$/.test(arg)) {
      flags.push(arg);
    } else if (arg === "-D" || arg === "-U" || arg.startsWith("-D") || arg.startsWith("-U")) {
      const op = arg.slice(0, 2);
      const value = arg.length === 2 ? options[++i] : arg.slice(2);
      if (typeof value !== "string" || !(op === "-D" ? macro : undef).test(value)) {
        throw new Error(`Invalid GCC macro option ${op}`);
      }
      flags.push(op, value);
    } else if (arg !== "-lm") {
      throw new Error(`Unsupported browser GCC option: ${JSON.stringify(arg).slice(0, 160)}`);
    }
  }
  return flags;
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
    if (request.language !== (objcPlus ? "objective_cplusplus_gcc" : "objective_c_gcc")) throw new Error("Unexpected GCC language ID");
    const {code, input, options, programArguments} = request;
    let flags;
    try {
      flags = compileFlags(options);
    } catch (error) {
      write(2, encoder.encode(`${error.message}\n`));
      return done(1);
    }
    const [wasmBinary, assembler, linker, {headers, libraries}, gccHeaders, objcHeaders] = await Promise.all([
      getAsset(`${frontend}.wasm.gz`),
      getAsset("wat2wasm.wasm.gz").then(WebAssembly.compile),
      getAsset("lld.wasm.gz").then(WebAssembly.compile),
      getAsset("sysroot.pack.gz").then(unpackSysroot),
      getAsset("gcc-headers.json.gz").then(b => JSON.parse(decoder.decode(b))),
      getAsset("objc-headers.json.gz").then(b => JSON.parse(decoder.decode(b))),
    ]);
    const instanceOptions = {wasmBinary, noInitialRun: true,
        print: text => write(1, encoder.encode(`${text}\n`)),
        printErr: text => write(2, encoder.encode(`${text}\n`)),
    };
    const compiler = await createCompiler(instanceOptions);
    const common = {cwd, directories: [cwd, "/ATO/tmp"], env: ["TMPDIR=/ATO/tmp"], write};
    const empty = new Uint8Array();
    async function compileOne(compiler, unit) {
      const fs = compiler.FS;
      fs.mkdirTree(cwd);
      fs.chdir(cwd);
      const withInput = new Map(headers);
      withInput.set(sourcePath, unit);
      withInput.set("/ATO/code", unit);
      withInput.set("/ATO/input", input);
      for (const [path, bytes] of withInput) {
        fs.mkdirTree(path.slice(0, path.lastIndexOf("/")));
        fs.writeFile(path, bytes);
      }
      fs.mkdirTree("/gcc-include/objc");
      for (const [name,text] of Object.entries(objcHeaders)) fs.writeFile(`/gcc-include/objc/${name}`,text);
      for (const [name, text] of Object.entries(gccHeaders)) fs.writeFile(`/gcc-include/${name}`, text);
      const status = compiler.callMain(["-nostdinc", "-isystem", "/gcc-include", "-isystem",
        `${resourceDir}/include`, "-isystem", "/include/wasm32-wasi", "-quiet", ...flags,
        sourcePath, "-o", "/ATO/code.wat"]);
      if (status) return {code: status};
      return runWasi(assembler, {...common, stdin: empty,
        files: new Map([["/ATO/code.wat", fs.readFile("/ATO/code.wat")]]),
        args: ["wat2wasm", "-r", "--enable-annotations", "/ATO/code.wat", "-o", "/ATO/code.o"]});
    }
    const inputs = [code, ...(request.additionalSource ? [request.additionalSource] : [])];
    const inputObjects = [];
    for (let i = 0; i < inputs.length; i++) {
      const assembled = await compileOne(i ? await createCompiler(instanceOptions) : compiler, inputs[i]);
      if (assembled.code) return done(assembled.code);
      const path = `/ATO/unit${i}.o`;
      libraries.set(path, assembled.readFile("/ATO/code.o"));
      inputObjects.push(path);
    }
    const runtime = await fetch(new URL("libobjc.a", assetBase));
    if (!runtime.ok) throw new Error("Missing GNU libobjc archive");
    libraries.set(`${targetLibrary}libobjc.a`, new Uint8Array(await runtime.arrayBuffer()));
    const linked = await runWasi(linker, {
      ...common, stdin: empty, files: libraries,
      args: ["wasm-ld", "-flavor", "wasm", "--max-memory=268435456", "-o", "/ATO/exe",
        `${targetLibrary}crt1.o`, ...inputObjects, "--whole-archive", `${targetLibrary}libobjc.a`, "--no-whole-archive", `${targetLibrary}libm.a`,
        `${targetLibrary}libc.a`, runtimeBuiltins],
    });
    if (linked.code !== 0) return done(linked.code);
    flush();
    const executable = linked.readFile("/ATO/exe");
    if (!executable) throw new Error("Linker did not produce a WASI executable");
    const program = await WebAssembly.compile(executable);
    const result = await runWasi(program, {
      ...common, stdin: input, args: ["/ATO/exe", ...programArguments],
      files: new Map([["/ATO/code", code], [sourcePath, code], ["/ATO/input", input], ["/ATO/exe", executable]]),
    });
    done(result.code);
  } catch (error) {
    flush();
    self.postMessage({type: "error", message: String(error?.message ?? error)});
  }
};
