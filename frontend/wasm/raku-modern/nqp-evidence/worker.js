importScripts('./moar.js');
onmessage = async ({ data: { name, source, args } }) => {
  const stdout = [], stderr = [];
  let instantiations = 0;
  try {
    const fetchBytes = async name => {
      const response = await fetch(name);
      if (!response.ok) throw Error(`${name}: ${response.status}`);
      return new Uint8Array(await response.arrayBuffer());
    };
    const response = await fetch('/members.txt');
    if (!response.ok) throw Error(`members: ${response.status}`);
    const members = (await response.text()).trim().split('\n');
    const [binary, files] = await Promise.all([
      fetchBytes('/moar.wasm'),
      Promise.all(members.map(async name => [name, await fetchBytes(`/nqp/${name}`)])),
    ]);
    const instantiate = WebAssembly.instantiate.bind(WebAssembly);
    WebAssembly.instantiate = async (...argv) => {
      const result = await instantiate(...argv);
      if (!(result.instance instanceof WebAssembly.Instance)) throw Error('missing Wasm instance');
      instantiations++;
      return result;
    };
    const vm = await createMoar({
      wasmBinary: binary,
      preRun: [m => {
        m.ENV.MVM_SPESH_DISABLE = '1';
        m.ENV.NQP_HOME = '/nqp';
        m.FS.mkdir('/nqp');
        for (const [file, bytes] of files) m.FS.writeFile(`/nqp/${file}`, bytes);
        m.FS.init(() => null, byte => { if (byte !== null) stdout.push(byte); },
                             byte => { if (byte !== null) stderr.push(byte); });
        if (source !== null) m.FS.writeFile('/program.nqp', source);
      }],
    });
    const status = vm.callMain(['--libpath=/nqp', '/nqp/nqp.moarvm', ...args]);
    postMessage({ name, status, stdout, stderr, instantiations, sab: typeof SharedArrayBuffer });
  } catch (e) {
    postMessage({ name, error: String(e), stack: e?.stack, stdout, stderr, instantiations });
  } finally { close(); }
};
