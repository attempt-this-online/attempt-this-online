importScripts('wasi-host.js');

// One disposable Worker per run; the caller owns termination.
self.onmessage = async ({ data: { language, code, input, options, programArguments } }) => {
  self.onmessage = null;
  const streams = mathStreams();
  try {
    if (language !== 'dirac') throw new Error('Unknown math runtime.');
    const module = await mathModule('dirac');
    const cwd = '/ATO/context';
    const { code: status } = await runWasi(module, {
      args: ['dirac', ...mathTokens(options), '/ATO/code', ...mathTokens(programArguments)],
      stdin: input, cwd,
      files: new Map([['/ATO/code', code], ['/ATO/input', input]]),
      directories: ['/tmp'], env: ['PWD=' + cwd, 'HOME=' + cwd, 'TMPDIR=/tmp', 'LANG=C.UTF-8', 'TZ=UTC'],
      write: streams.write,
    });
    streams.done(status);
  } catch (error) {
    streams.error(error);
  }
};

importScripts('math-streams.js');
