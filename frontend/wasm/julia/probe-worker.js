// Reproduction only: fixed test programs on a private loopback origin. Not a production worker.
self.onmessage = async ({ data: { code, input, programArguments, options } }) => {
  const CAP = 128 * 1024;
  const buffers = [new Uint8Array(CAP), new Uint8Array(CAP)];
  const sizes = [0, 0];
  const truncated = [false, false];
  const push = stream => byte => {
    if (byte === null) return;
    if (sizes[stream] < CAP) buffers[stream][sizes[stream]++] = byte;
    else truncated[stream] = true;
  };
  const finish = code => {
    for (const [i, type] of ['stdout', 'stderr'].entries()) {
      const bytes = buffers[i].subarray(0, sizes[i]);
      if (bytes.length) postMessage({type, bytes}, [bytes.buffer]);
    }
    postMessage({type: 'done', code, truncated});
  };
  const fail = err => postMessage({type: 'error', message: String(err)});
  try {
    if (options.length) throw new Error('Legacy runner does not implement Julia CLI options');
    if (programArguments.some(arg => arg.includes('\0'))) throw new Error('NUL in argument');
    const [image, wasm] = await Promise.all(['data', 'wasm'].map(async ext => {
      const response = await fetch(`./julia.${ext}`);
      if (!response.ok) throw new Error(`Julia ${ext}: ${response.status}`);
      return response.arrayBuffer();
    }));
    let status;
    self.Module = {
      noInitialRun: true,
      noFSInit: true,
      wasmBinary: new Uint8Array(wasm),
      getPreloadedPackage: () => image,
      print: () => {},
      printErr: () => {},
      quit(code, error) { status = code; throw error; },
      onRuntimeInitialized() {
        try {
          FS.init(() => null, push(0), push(1));
          FS.mkdirTree('/ATO/context');
          FS.mkdir('/ATO/home');
          ENV.HOME = '/ATO/home';
          FS.writeFile('/ATO/code', code);
          FS.writeFile('/ATO/input', input);
          FS.writeFile('/.ato-args', programArguments.map(arg => `${arg}\0`).join(''));
          FS.symlink('/sys.ji', '/ATO/context/sys.ji');
          FS.chdir('/ATO/context');
          Module._jl_initialize();
          const thunk = allocateUTF8(`
Core.eval(Base, :(stdin = open("/ATO/input")));
Core.eval(Base, :(PROGRAM_FILE = "/ATO/code"));
append!(ARGS, split(read("/.ato-args", String), Char(0); keepempty=true)[1:end-1]);
Base.include_string(Main, read("/ATO/code", String), "/ATO/code");
`);
          const result = Module._jl_eval_string(thunk);
          _free(thunk);
          finish(status ?? (result === 0 ? 1 : 0));
        } catch (error) {
          if (status !== undefined) finish(status);
          else fail(error);
        }
      },
    };
    importScripts('./julia.js');
  } catch (error) {
    fail(error);
  }
};
