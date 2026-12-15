/* global importScripts, runWasi, createF951 */
// One disposable classic Worker owns compilation, linking and program execution.
importScripts("./wasi-host.js", "./assets/fortran/f951.js");

const assetBase = new URL("./assets/fortran/", self.location.href);
const outputLimit = 128 * 1024;
const outputChunk = 8 * 1024;
const outputTypes = ["stdout", "stderr"];
const cwd = "/ATO/context";
const encoder = new TextEncoder();
const libraries = ["crt1-command.o", "libgfortran.a", "libsignal.a", "libc.a", "libm.a", "builtins.a"];

async function getAsset(name) {
  const response = await fetch(new URL(name, assetBase));
  if (!response.ok || !response.body) {
    throw new Error(`Could not load Fortran asset ${name} (HTTP ${response.status})`);
  }
  return new Response(response.body.pipeThrough(new DecompressionStream("gzip"))).arrayBuffer();
}

// f951 receives a deliberately small, single-source subset of driver flags.
function compileFlags(options) {
  for (const arg of options) {
    if (!/^-(?:O[0-3s]?|w|Wall|Wextra|Werror|std=(?:f95|f2003|f2008|f2018|gnu|legacy)|f(?:implicit-none|free-form|fixed-form|no-range-check))$/.test(arg)) {
      throw new Error(`Unsupported browser Fortran option: ${JSON.stringify(arg).slice(0, 160)}`);
    }
  }
  return options;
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
    if (request.language !== "gfortran") throw new Error("Unexpected Fortran language ID");
    const {code, input, options, programArguments} = request;
    let flags;
    try {
      flags = compileFlags(options);
    } catch (error) {
      write(2, encoder.encode(`${error.message}\n`));
      return done(1);
    }
    const [compiler, assembler, linker, libraryFiles] = await Promise.all([
      getAsset("f951.wasm.gz").then(wasmBinary => createF951({wasmBinary, noInitialRun: true,
        print: text => write(1, encoder.encode(`${text}\n`)),
        printErr: text => write(2, encoder.encode(`${text}\n`)),
      })),
      getAsset("wat2wasm.wasm.gz").then(WebAssembly.compile),
      getAsset("lld.wasm.gz").then(WebAssembly.compile),
      Promise.all(libraries.map(async name => ["/"+name, new Uint8Array(await getAsset(name+".gz"))])).then(rows => new Map(rows)),
    ]);
    const fs = compiler.FS;
    fs.mkdirTree(cwd);
    fs.chdir(cwd);
    fs.writeFile("/ATO/code.f90", code);
    const status = compiler.callMain(["-quiet", ...flags, "/ATO/code.f90", "-o", "/ATO/code.wat"]);
    if (status) return done(status);
    const common = {cwd, directories: [cwd, "/ATO/tmp"], env: ["TMPDIR=/ATO/tmp"], write};
    const empty = new Uint8Array();
    const assembled = await runWasi(assembler, {...common, stdin: empty,
      files: new Map([["/ATO/code.wat", fs.readFile("/ATO/code.wat")]]),
      args: ["wat2wasm", "-r", "--enable-annotations", "/ATO/code.wat", "-o", "/ATO/code.o"]});
    if (assembled.code) return done(assembled.code);
    libraryFiles.set("/ATO/code.o", assembled.readFile("/ATO/code.o"));
    const linked = await runWasi(linker, {
      ...common, stdin: empty, files: libraryFiles,
      args: ["wasm-ld", "-flavor", "wasm", "--max-memory=268435456", "-o", "/ATO/exe",
        "/crt1-command.o", "/ATO/code.o", "/libgfortran.a", "/libsignal.a", "/libm.a", "/libc.a", "/builtins.a"],
    });
    if (linked.code !== 0) return done(linked.code);
    flush();
    const executable = linked.readFile("/ATO/exe");
    if (!executable) throw new Error("Linker did not produce a WASI executable");
    const program = await WebAssembly.compile(executable);
    const result = await runWasi(program, {
      ...common, stdin: input, args: ["/ATO/exe", ...programArguments],
      files: new Map([["/ATO/code", code], ["/ATO/code.f90", code], ["/ATO/input", input], ["/ATO/exe", executable]]),
    });
    done(result.code);
  } catch (error) {
    flush();
    self.postMessage({type: "error", message: String(error?.message ?? error)});
  }
};
