importScripts('math-streams.js');

self.onmessage = async ({ data: { language, code, input, options, programArguments } }) => {
  self.onmessage = null;
  const streams = mathStreams();
  try {
    if (language !== 'pari_gp') throw new Error('Unknown math runtime.');
    const response = await fetch(mathAsset('pari_gp.wasm'), { redirect: 'error' });
    if (!response.ok) throw new Error(`Could not load PARI/GP (${response.status}).`);
    const wasmBinary = await response.arrayBuffer();
    importScripts(mathAsset('pari_gp.js').href);
    const cwd = '/ATO/context';
    let inputAt = 0, exited;
    const gp = await createMathGP({
      wasmBinary,
      onExit(code) { exited = code; },
      preRun: [module => {
        const fs = module.FS;
        fs.mkdirTree(cwd);
        fs.chdir(cwd);
        fs.writeFile('/ATO/code', code);
        fs.writeFile('/ATO/input', input);
        module.ENV.PWD = cwd;
        module.ENV.HOME = cwd;
        module.ENV.LANG = 'C.UTF-8';
        module.ENV.TZ = 'UTC';
        fs.init(() => inputAt < input.length ? input[inputAt++] : null, () => {}, () => {});
        for (const fd of [1, 2]) {
          const stream = fs.getStream(fd);
          stream.stream_ops = { ...stream.stream_ops, write(_stream, buffer, offset, length) {
            streams.write(fd, buffer.subarray(offset, offset + length));
            return length;
          } };
        }
      }],
    });
    const status = gp.callMain(['-q', ...mathTokens(options), '/ATO/code', ...mathTokens(programArguments)]);
    streams.done(exited ?? status ?? 0);
  } catch (error) {
    streams.error(error);
  }
};
