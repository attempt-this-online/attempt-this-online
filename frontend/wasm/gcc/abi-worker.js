importScripts('./wasi-host.js');
const fetchBytes = async name => {
  const res = await fetch(name);
  if (!res.ok) throw new Error(`${name}: ${res.status}`);
  return new Uint8Array(await res.arrayBuffer());
};
const load = name => fetchBytes(name).then(WebAssembly.compile);
async function compileFixture(note) {
  importScripts('./cc1.js');
  const res = await fetch('cc1-input.json');
  if (!res.ok) throw new Error(`cc1-input.json: ${res.status}`);
  const files = await res.json();
  const cc1 = await createGccCc1({
    noInitialRun: true,
    print: text => note(1, `${text}\n`),
    printErr: text => note(2, `${text}\n`),
  });
  const {FS} = cc1;
  FS.mkdirTree('/ATO/context');
  FS.chdir('/ATO/context');
  for (const [path, data] of Object.entries(files)) {
    FS.mkdirTree(path.slice(0, path.lastIndexOf('/')));
    FS.writeFile(path, Uint8Array.from(atob(data), c => c.charCodeAt(0)));
  }
  const code = cc1.callMain(['-nostdinc', '-isystem', '/headers/gcc', '-isystem',
    '/headers/clang', '-isystem', '/headers/wasi', '-quiet', '/ATO/code.c', '-o', '/ATO/code.wat']);
  if (code) throw new Error(`GCC exit ${code}`);
  return FS.readFile('/ATO/code.wat');
}
self.onmessage = async ({data}) => {
  const output = [];
  const writer = (fd, bytes) => output.push([fd, new TextDecoder().decode(bytes)]);
  try {
    const watSource = data === 'browser-cc1'
      ? compileFixture((fd, text) => output.push([fd, text])) : fetchBytes('code.wat');
    const [wat, as, lld] = await Promise.all([watSource, load('wat2wasm.wasm'), load('lld.wasm')]);
    const opt = {cwd: '/', write: writer};
    const assembled = await runWasi(as, {...opt, args: ['wat2wasm','-r','--enable-annotations','/code.wat','-o','/code.o'], files: new Map([['/code.wat',wat]])});
    if (assembled.code) throw new Error(`assembler exit ${assembled.code}`);
    const files = new Map([['/code.o', assembled.readFile('/code.o')]]);
    for (const name of ['crt1-command.o','libc.a','libm.a','builtins.a']) files.set('/'+name,await fetchBytes(name));
    const linked = await runWasi(lld,{...opt, files, args: ['wasm-ld','-flavor','wasm','--max-memory=268435456', '/crt1-command.o', '/code.o', '/libm.a', '/libc.a', '/builtins.a','-o','/code.wasm']});
    if (linked.code) throw new Error(`linker exit ${linked.code}`);
    const executed = await runWasi(await WebAssembly.compile(linked.readFile('/code.wasm')),{...opt, args: ['/ATO/exe']});
    self.postMessage({code: executed.code, output});
  } catch (e) { self.postMessage({error: String(e), output}); }
};
