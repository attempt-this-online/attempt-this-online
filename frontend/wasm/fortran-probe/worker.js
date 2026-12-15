importScripts('./wasi-host.js');
const fetchBytes = async name => {
  const res = await fetch(name);
  if (!res.ok) throw new Error(`${name}: ${res.status}`);
  return new Uint8Array(await res.arrayBuffer());
};
const load = name => fetchBytes(name).then(WebAssembly.compile);
async function compileSource(source, note) {
  importScripts('./f951.js');
  const f = await createF951({noInitialRun:true, print: s=>note(1,s+'\n'),printErr:s=>note(2,s+'\n')});
  f.FS.writeFile('/code.f90', source);
  if(f.callMain(['-quiet','/code.f90','-o','/code.wat'])) throw Error('f951 exit');
  return f.FS.readFile('/code.wat');
}
self.onmessage = async ({data}) => {
  const output = [];
  const writer = (fd, bytes) => output.push([fd, new TextDecoder().decode(bytes)]);
  try {
    const watSource = compileSource(data, (fd,text)=>output.push([fd,text]));
    const [wat, as, lld] = await Promise.all([watSource, load('wat2wasm.wasm'), load('lld.wasm')]);
    const opt = {cwd: '/', write: writer};
    const assembled = await runWasi(as, {...opt, args: ['wat2wasm','-r','--enable-annotations','/code.wat','-o','/code.o'], files: new Map([['/code.wat',wat]])});
    if (assembled.code) throw new Error(`assembler exit ${assembled.code}`);
    const files = new Map([['/code.o', assembled.readFile('/code.o')]]);
    for (const name of ['crt1-command.o','libc.a','libm.a','libgfortran.a','libsignal.a','builtins.a']) files.set('/'+name,await fetchBytes(name));
    const linked = await runWasi(lld,{...opt, files, args: ['wasm-ld','-flavor','wasm','--max-memory=268435456', '/crt1-command.o', '/code.o', '/libgfortran.a','/libsignal.a','/libm.a', '/libc.a', '/builtins.a','-o','/code.wasm']});
    if (linked.code) throw new Error(`linker exit ${linked.code}`);
    const executed = await runWasi(await WebAssembly.compile(linked.readFile('/code.wasm')),{...opt, args: ['/ATO/exe']});
    self.postMessage({code: executed.code, output});
  } catch (e) { self.postMessage({error: String(e), output}); }
};
