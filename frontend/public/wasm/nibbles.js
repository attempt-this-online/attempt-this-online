// Nibbles 1.01 parser/generator followed by GHC’s browser-hosted bytecode interpreter.
importScripts('wasi-host.js');

const nibblesBase = './assets/nibbles/';
const nibblesLimit = 128 * 1024;
self.onmessage = async ({ data }) => {
  self.onmessage = null;
  try {
    const { language, code, input, options = [], programArguments = [] } = data;
    if (language !== 'nibbles') throw Error('Unknown Nibbles runtime.');
    const flags = new Set(['-simple', '-r', '-hs', '-c', '-e', '-v']);
    if (options.some(arg => !flags.has(arg))) throw Error('Unknown Nibbles option.');
    // These are the prefixes tested by Nibbles's isNibblesArg, not shell arguments.
    if (programArguments.some(arg => !/^(?:[(\["']|-?[0-9])/.test(arg) || /\0/.test(arg) ||
      (/^-?[0-9]/.test(arg) && /\.nb[lb]$/.test(arg)))) {
      throw Error('Nibbles arguments must start with a number, string, character, list or tuple.');
    }
    const response = await fetch(nibblesBase + 'nibbles.wasm', { redirect: 'error' });
    if (!response.ok) throw Error(`Nibbles generator: HTTP ${response.status}`);
    const module = await WebAssembly.compile(await response.arrayBuffer());
    const counts = [0, 0], truncated = [false, false];
    const result = runWasiSync(module, {
      files: new Map([['/ATO/code.nbl', code]]),
      args: ['nibbles', ...options, '/ATO/code.nbl', ...programArguments],
      stdin: input, env: ['LANG=C.UTF-8', 'TZ=UTC'],
      write(fd, bytes) {
        const i = fd - 1;
        const n = Math.min(nibblesLimit - counts[i], bytes.length);
        counts[i] += n;
        if (n < bytes.length) truncated[i] = true;
        if (n) {
          const part = bytes.slice(0, n);
          postMessage({type: i ? 'stderr' : 'stdout', bytes: part}, [part.buffer]);
        }
      },
    });
    if (result.code || options.some(arg => ['-hs', '-e', '-c', '-v'].includes(arg))) {
      postMessage({ type: 'done', code: result.code, truncated });
      return;
    }
    const generated = result.readFile('/out.hs');
    if (!generated) throw Error('Nibbles did not generate Haskell.');
    importScripts(nibblesBase + 'ghc-runner.js');
    await self.onmessage({ data: {
      language: 'haskell', code: generated, input, programArguments, counts, truncated,
    } });
  } catch (error) {
    postMessage({type: 'error', message: error instanceof Error ? error.message : String(error)});
  }
};
