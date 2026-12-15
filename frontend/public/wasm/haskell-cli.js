importScripts('wasi-host.js');

// Match the argument order of the catalog's shell runners. Whitespace's ignores
// both argument arrays; Haskell's runtime options are disabled at link time.
const split = list => list.flatMap(arg => arg.split('\0'));
const commands = Object.freeze({
  whitespace: () => ['wspace', '/ATO/code'],
  nekomata: (options, args) => ['Nekomata', ...split(options), '-s', '-u', '/ATO/code', ...split(args)],
  hops: (options, args) => ['hops', ...split(options), '-f', '/ATO/code', ...split(args)],
});
const limit = 128 * 1024;
const cwd = '/ATO/context';

self.onmessage = async ({ data: { language, code, input, options, programArguments } }) => {
  // The caller owns Worker termination for Stop and timeouts.
  self.onmessage = null;
  if (!Object.hasOwn(commands, language)) {
    self.postMessage({ type: 'error', message: 'Unknown Haskell-built runtime.' });
    return;
  }
  const args = commands[language](options, programArguments);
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
    const assets = new URL('./assets/haskell/', self.location.href);
    async function read(name) {
      const response = await fetch(new URL(name, assets), { redirect: 'error' });
      if (!response.ok) throw new Error(`Could not load ${name} (${response.status}).`);
      return response.arrayBuffer();
    }
    const files = new Map([['/ATO/code', code], ['/ATO/input', input]]);
    const [module, database] = await Promise.all([
      read(`${language}.wasm`).then(WebAssembly.compile),
      language === 'hops' ? read('hops-stub.db') : null,
    ]);
    if (database) files.set('/opt/hops/data/stub.db', new Uint8Array(database));
    const { code: status } = await runWasi(module, {
      args, stdin: input, cwd,
      files,
      directories: ['/tmp', '/ATO/home'], env: ['PWD=' + cwd, 'HOME=/ATO/home', 'TMPDIR=/tmp', 'LANG=C.UTF-8', 'TZ=UTC'],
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
