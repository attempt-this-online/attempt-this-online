/* global importScripts, runWasi */
// One disposable classic Worker owns Koka code generation, Clang, lld and the executable.
importScripts("./wasi-host.js");

const assetBase = new URL("./assets/koka/", self.location.href);
const outputLimit = 128 * 1024;
const outputChunk = 8 * 1024;
const outputTypes = ["stdout", "stderr"];
const cwd = "/ATO/context";
const buildDir = "/ATO/koka-build";
const coreModules = new Set(["std_core_types", "std_core_hnd", "std_core"].map((name) => `${buildDir}/${name}`));
const targetLibrary = "/lib/wasm32-wasi/";
const resourceDir = "/lib/clang/22";
const runtimeBuiltins = `${resourceDir}/lib/wasi/libclang_rt.builtins-wasm32.a`;
const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", {fatal: true});
const empty = new Uint8Array();

async function getAsset(name) {
  const response = await fetch(new URL(name, assetBase));
  if (!response.ok || !response.body) {
    throw new Error(`Could not load Koka asset ${name} (HTTP ${response.status})`);
  }
  return new Response(response.body.pipeThrough(new DecompressionStream("gzip"))).arrayBuffer();
}

function unpack(buffer) {
  const length = new DataView(buffer).getUint32(0, true);
  const index = JSON.parse(decoder.decode(new Uint8Array(buffer, 4, length)));
  const files = new Map();
  let offset = 4 + length;
  for (const [path, bytes] of index) {
    files.set(path, new Uint8Array(buffer, offset, bytes));
    offset += bytes;
  }
  if (offset !== buffer.byteLength) throw new Error("Invalid Koka filesystem pack size");
  return files;
}

async function loadModule(filename) {
  return WebAssembly.compile(await getAsset(filename));
}

function supportedOption(arg) {
  return /^(?:-O[0-3]?|--optimize(?:=[0-3])?|-v[0-2]?|--verbose(?:=[0-2])?|--show(?:kind|type|hiddentype)sigs|--showspan|--checkcore)$/.test(arg);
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
    if (request.language !== "koka") throw new Error("Unexpected Koka language ID");
    const {code, input, options, programArguments} = request;
    const unsupported = options.find((arg) => !supportedOption(arg));
    if (unsupported !== undefined) {
      write(2, encoder.encode(`Unsupported browser Koka option: ${JSON.stringify(unsupported).slice(0, 160)}\n`));
      return done(1);
    }
    const [koka, kokaFiles, clang, linker, sysroot] = await Promise.all([
      loadModule("koka.wasm.gz"), getAsset("koka.pack.gz").then(unpack),
      loadModule("clang.wasm.gz"), loadModule("lld.wasm.gz"), getAsset("sysroot.pack.gz").then(unpack),
    ]);
    const atoFiles = new Map([["/ATO/code", code], ["/ATO/input", input]]);
    const compileFiles = new Map([...kokaFiles, ...atoFiles, ["/ATO/code.kk", code]]);
    const common = {cwd, directories: [cwd, buildDir, "/ATO/tmp", "/ATO/home"],
      env: ["PWD=/ATO/context", "HOME=/ATO/home", "TMPDIR=/ATO/tmp", "LANG=C.UTF-8"], write};
    const generated = await runWasi(koka, {
      ...common, stdin: empty, files: compileFiles, write: (_fd, bytes) => write(2, bytes),
      args: ["/opt/koka/bin/koka", "--color=none", ...options, "--console=raw",
        "--sharedir=/opt/koka", "--libdir=/opt/koka/libobj", "--editor=none", "--cc=clang", "--target=c32",
        `--outputdir=${buildDir}`, "/ATO/code.kk", "-o", "/ATO/exe"],
    });
    const manifest = generated.readFile("/ATO/koka-units");
    // The shell wrapper attempts to execute /ATO/exe even if compilation fails.
    if (generated.code !== 0 || !manifest) return done(127);
    const units = [...new Set(decoder.decode(manifest).trimEnd().split("\n"))];
    if (units.length > 128 || units.some((path) => !path.startsWith(`${buildDir}/`) || !path.endsWith(".c"))) {
      throw new Error("Invalid or oversized Koka translation-unit manifest");
    }
    const compileInputs = new Map([...kokaFiles, ...sysroot]);
    const objects = new Map(sysroot);
    for (const path of units) {
      const source = generated.readFile(path);
      const header = generated.readFile(path.slice(0, -2) + ".h");
      if (coreModules.has(path.slice(0, -2))) continue;
      if (!source || !header) throw new Error(`Missing generated Koka translation unit ${path}`);
      compileInputs.set(path, source);
      compileInputs.set(path.slice(0, -2) + ".h", header);
    }
    const objectPaths = [];
    for (const source of units) {
      const base = source.slice(0, -2);
      const object = base + ".o";
      if (coreModules.has(base)) {
        const bytes = kokaFiles.get(object);
        if (!bytes) throw new Error(`Missing bundled Koka object ${object}`);
        objects.set(object, bytes);
        objectPaths.push(object);
        continue;
      }
      const compiled = await runWasi(clang, {
        ...common, stdin: empty, files: compileInputs,
        args: ["clang", "-cc1", "-triple", "wasm32-unknown-wasi", "-emit-obj", "-O1",
          "-std=gnu11", "-fgnuc-version=4.2.1", "-isysroot", "/", "-resource-dir", resourceDir,
          "-internal-isystem", `${resourceDir}/include`, "-internal-isystem", "/include/wasm32-wasi",
          "-internal-isystem", "/include", "-I", buildDir, "-I", "/opt/koka/kklib/include",
          "-o", object, source],
      });
      if (compiled.code !== 0) return done(127);
      const bytes = compiled.readFile(object);
      if (!bytes) throw new Error(`Clang did not produce ${object}`);
      objects.set(object, bytes);
      objectPaths.push(object);
    }
    const runtime = "/opt/koka/kklib.o";
    objects.set(runtime, kokaFiles.get(runtime));
    const linked = await runWasi(linker, {
      ...common, stdin: empty, files: objects,
      args: ["wasm-ld", "-flavor", "wasm", "--max-memory=268435456", "-z", "stack-size=8388608",
        "-o", "/ATO/exe", `${targetLibrary}crt1.o`, ...objectPaths, runtime, `${targetLibrary}libm.a`,
        `${targetLibrary}libc.a`, runtimeBuiltins],
    });
    if (linked.code !== 0) return done(127);
    const executable = linked.readFile("/ATO/exe");
    if (!executable) throw new Error("lld did not produce a Koka WASI executable");
    flush();
    const program = await WebAssembly.compile(executable);
    atoFiles.set("/ATO/exe", executable);
    const result = await runWasi(program, {
      ...common, stdin: input, args: ["/ATO/exe", ...programArguments], files: atoFiles,
    });
    done(result.code);
  } catch (error) {
    flush();
    self.postMessage({type: "error", message: String(error?.message ?? error)});
  }
};
