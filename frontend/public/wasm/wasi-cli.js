importScripts('wasi-host.js');

const commands = Object.freeze({
  bc: ['bc'],
  bracmat: ['bracmat'],
  jq: ['jq', '-f'],
  lolcode: ['lci'],
  sed: ['sed', '-f'],
});
const limit = 128 * 1024;
const cwd = '/ATO/context';

self.onmessage = async ({ data: { language, code, input, options, programArguments } }) => {
  // The caller owns Worker termination for Stop and timeouts.
  self.onmessage = null;
  if (!Object.hasOwn(commands, language)) {
    self.postMessage({ type: 'error', message: 'Unknown WASI runtime.' });
    return;
  }
  const [command, ...flags] = commands[language];
  let main = '/ATO/code';
  if (language === 'bracmat') {
    // As in the original shell's command substitution: one byte-string argv,
    // without trailing newlines or embedded NULs.
    const body = code.filter(byte => byte !== 0);
    let end = body.length;
    while (body[end - 1] === 10) end--;
    main = body.subarray(0, end);
  }
  const tokens = list => list.flatMap(arg => arg.split('\0')); // ATO yargs splits on NUL.
  const args = [command, ...tokens(options), ...flags, main, ...tokens(programArguments)];
  const sizes = [0, 0], truncated = [false, false];
  const buffers = [new Uint8Array(4096), new Uint8Array(4096)];
  const pending = [0, 0], sent = [false, false];
  const flush = stream => {
    if (!pending[stream]) return;
    const bytes = buffers[stream].slice(0, pending[stream]);
    self.postMessage({ type: stream ? 'stderr' : 'stdout', bytes }, [bytes.buffer]);
    pending[stream] = 0;
    sent[stream] = true;
  };
  try {
    const asset = new URL(`./assets/wasi/${language}.wasm`, self.location.href);
    const response = await fetch(asset, {redirect: 'error'});
    if (!response.ok) throw new Error(`Could not load ${language} (${response.status}).`);
    const module = await WebAssembly.compile(await response.arrayBuffer());
    const { code: status } = await runWasi(module, {
      args, stdin: input, cwd,
      files: new Map([['/ATO/code', code], ['/ATO/input', input]]),
      directories: ['/tmp'], env: ['PWD=' + cwd, 'HOME=' + cwd, 'TMPDIR=/tmp', 'LANG=C.UTF-8', 'TZ=UTC'],
      write(fd, bytes) {
        const stream = fd - 1;
        let remain = Math.min(bytes.length, limit - sizes[stream]);
        if (remain < bytes.length) truncated[stream] = true;
        sizes[stream] += remain;
        let pos = 0;
        while (remain) {
          const count = Math.min(remain, buffers[stream].length - pending[stream]);
          buffers[stream].set(bytes.subarray(pos, pos + count), pending[stream]);
          pending[stream] += count;
          pos += count;
          remain -= count;
          if (!sent[stream] || pending[stream] === buffers[stream].length) flush(stream);
        }
      },
    });
    flush(0);
    flush(1);
    self.postMessage({ type: 'done', code: status, truncated });
  } catch (error) {
    flush(0);
    flush(1);
    self.postMessage({ type: 'error', message: error instanceof Error ? error.message : String(error) });
  }
};
