importScripts('./moar.js');
onmessage = async ({ data: { name, input, args } }) => {
  const stdout = [], stderr = [];
  let instantiations = 0;
  try {
    const binary = await (await fetch('./moar.wasm')).arrayBuffer();
    const fixture = name === 'debug-disabled' ? 'hello' : name;
    const bytecode = name === 'version' ? null : await (await fetch(`./${fixture}.moarvm`)).arrayBuffer();
    const instantiate = WebAssembly.instantiate.bind(WebAssembly);
    WebAssembly.instantiate = async (...argv) => {
      const result = await instantiate(...argv);
      if (!(result.instance instanceof WebAssembly.Instance)) throw Error('missing Wasm instance');
      instantiations++;
      return result;
    };
    let inputOffset = 0;
    const vm = await createMoar({
      wasmBinary: binary,
      preRun: [m => {
        m.ENV.MVM_SPESH_DISABLE = '1';
        m.FS.init(() => inputOffset < input.length ? input[inputOffset++] : null,
                  byte => { if (byte !== null) stdout.push(byte); },
                  byte => { if (byte !== null) stderr.push(byte); });
        m.FS.writeFile('/gate-input.txt', 'virtual file: correct bytes\n');
        if (bytecode) m.FS.writeFile('/program.moarvm', new Uint8Array(bytecode));
      }],
    });
    const status = vm.callMain(args ?? (name === 'version' ? ['--version'] : ['--libpath=/', '/program.moarvm']));
    postMessage({ name, status, stdout, stderr, inputOffset, instantiations, sab: typeof SharedArrayBuffer });
  } catch (e) {
    postMessage({ name, error: String(e), stack: e?.stack, stdout, stderr, instantiations });
  } finally { close(); }
};
