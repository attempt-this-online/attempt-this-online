importScripts('./moar.js');
onmessage = async ({ data: { name, source, args, input, options } }) => {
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
      Promise.all(members.map(async name => [name, await fetchBytes(`/runtime/${name}`)])),
    ]);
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
        m.ENV.NQP_HOME = '/nqp';
        m.ENV.RAKUDO_HOME = '/rakudo';
        m.ENV.HOME = '/ATO';
        for (const dir of ['/nqp', '/nqp/lib', '/rakudo', '/rakudo/runtime', '/rakudo/runtime/Perl6',
                           '/rakudo/runtime/Perl6/BOOTSTRAP', '/rakudo/runtime/Raku', '/rakudo/core',
                           '/rakudo/site', '/rakudo/vendor', '/ATO', '/ATO/context']) m.FS.mkdir(dir);
        for (const [file, bytes] of files) m.FS.writeFile(`/${file}`, bytes);
        m.FS.init(() => inputOffset < input.length ? input[inputOffset++] : null,
                  byte => { if (byte !== null) stdout.push(byte & 0xff); },
                  byte => { if (byte !== null) stderr.push(byte & 0xff); });
        m.FS.chdir('/ATO/context');
        m.FS.writeFile('/ATO/program.raku', source);
      }],
    });
    const status = vm.callMain(['--execname=/rakudo/bin/raku', '--libpath=/rakudo/runtime',
      '--libpath=/nqp/lib', '/rakudo/runtime/rakudo.moarvm', ...options, '/ATO/program.raku', ...args]);
    postMessage({ name, status, stdout, stderr, instantiations, sab: typeof SharedArrayBuffer });
  } catch (e) {
    postMessage({ name, error: String(e), stack: e?.stack, stdout, stderr, instantiations });
  } finally { close(); }
};
