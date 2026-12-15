// Shared fixed Clang/WASI assets and VFS helpers. Replace Clang's request handler.
importScripts("./clang-wasi.js");
async function cognateAsset(name) {
  const r = await fetch(new URL(`./assets/cognate/${name}`, self.location.href));
  if (!r.ok) throw new Error(`Missing Cognate asset: ${name}`);
  return new Uint8Array(await r.arrayBuffer());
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
    if (request.language !== "cognate") throw new Error("Unexpected Cognate language ID");
    const {code, input, options, programArguments} = request;
    if (options.length) throw new Error("Cognate compiler options are not supported");
    const [compiler, linker, {headers, libraries}] = await Promise.all([
      getAsset("clang.wasm.gz").then((bytes) => WebAssembly.compile(bytes)),
      getAsset("lld.wasm.gz").then((bytes) => WebAssembly.compile(bytes)),
      getAsset("sysroot.pack.gz").then(unpackSysroot),
    ]);
    const empty = new Uint8Array();
    const common = {cwd, directories: [cwd, "/ATO/tmp"], env: ["TMPDIR=/ATO/tmp"], write};
    const [cognac, blockHeader, blockRuntime, blockData] = await Promise.all(
      ["cognac.wasm", "Block.h", "runtime.o", "data.o"].map(cognateAsset));
    const sourcePath = "/ATO/program.cog";
    const generated = await runWasi(await WebAssembly.compile(cognac), {
      ...common, stdin: empty, files: new Map([[sourcePath, code]]), args: ["cognac", sourcePath],
    });
    if (generated.code !== 0) return done(generated.code);
    const cSource = generated.readFile("/ATO/program.c");
    if (!cSource) throw new Error("Cognate did not emit C");
    headers.set("/include/Block.h", blockHeader);
    libraries.set("/runtime.o", blockRuntime);
    libraries.set("/data.o", blockData);
    headers.set("/ATO/code.c", cSource);
    headers.set("/ATO/code", code);
    headers.set("/ATO/input", input);
    const compiled = await runWasi(compiler, {
      ...common, stdin: empty, files: headers,
      args: ["clang", "-cc1", "-triple", "wasm32-unknown-wasi", "-emit-obj",
        "-fgnuc-version=4.2.1", "-isysroot", "/", "-resource-dir", resourceDir,
        "-internal-isystem", `${resourceDir}/include`, "-internal-isystem", "/include/wasm32-wasi",
        "-internal-isystem", "/include", "-fblocks", "-O1", "-o", "/ATO/code.o", "/ATO/code.c"],
    });
    if (compiled.code !== 0) return done(compiled.code);
    flush();
    const object = compiled.readFile("/ATO/code.o");
    if (!object) throw new Error("Clang did not produce an object file");
    libraries.set("/ATO/code.o", object);
    const linked = await runWasi(linker, {
      ...common, stdin: empty, files: libraries,
      args: ["wasm-ld", "-flavor", "wasm", "--stack-first", "-z", "stack-size=2097152", "--max-memory=134217728", "-o", "/ATO/exe",
        `${targetLibrary}crt1.o`, "/ATO/code.o", "/runtime.o", "/data.o", `${targetLibrary}libm.a`,
        `${targetLibrary}libc.a`, runtimeBuiltins],
    });
    if (linked.code !== 0) return done(linked.code);
    flush();
    const executable = linked.readFile("/ATO/exe");
    if (!executable) throw new Error("Linker did not produce a WASI executable");
    const program = await WebAssembly.compile(executable);
    const result = await runWasi(program, {
      ...common, stdin: input, args: ["/ATO/exe", ...programArguments],
      files: new Map([["/ATO/code", code],  ["/ATO/input", input], ["/ATO/exe", executable]]),
    });
    done(result.code);
  } catch (error) {
    flush();
    self.postMessage({type: "error", message: String(error?.message ?? error)});
  }
};
