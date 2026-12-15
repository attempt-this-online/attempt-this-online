/* One request per Worker; the only fetched resource is the local Wasm VM. */
'use strict';

// IDs passed to the C runtime; keep in order with enum dialect.
const languages = [
  'alphuck', 'brainbool', 'brainlove', 'tinybf', 'extended_brainfuck_type_I',
  'random_brainfuck', 'ooocode',
];

function brainboolFlags(options, args) {
  let flags = 0;
  let parse = true;
  let file;
  // GNU getopt permutes options to the front, then the script shifts until
  // just the last positional argument remains. Never open a user-chosen path.
  for (const arg of [...options, 'code', ...args]) {
    if (parse && arg === '--') parse = false;
    else if (parse && arg.length > 1 && arg.startsWith('-')) {
      for (const flag of arg.slice(1)) {
        if (flag === 'b') flags |= 1;
        else if (flag === 'B') flags |= 2;
        else throw new Error('Brainbool only supports -b, -B and --');
      }
    } else file = arg;
  }
  if (file !== 'code' && file !== './code') throw new Error('Brainbool can run only the editor source');
  return flags;
}

self.onmessage = async ({ data: request }) => {
  self.onmessage = null;
  try {
    const dialect = languages.indexOf(request.language);
    if (dialect < 0) throw new Error('Unsupported brainfuck dialect');
    if (!(request.code instanceof Uint8Array) || !(request.input instanceof Uint8Array)) {
      throw new Error('Source and stdin must be Uint8Array');
    }
    if (request.code.length > 4 * 1024 * 1024) throw new Error('Source exceeds the 4 MiB limit');
    if (!Array.isArray(request.options) || !Array.isArray(request.programArguments) ||
        [...request.options, ...request.programArguments].some(arg => typeof arg !== 'string' || arg.includes('\0'))) {
      throw new Error('Invalid interpreter options or program arguments');
    }
    let flags = 0;
    if (request.language === 'brainbool') flags = brainboolFlags(request.options, request.programArguments);
    else if (request.options.length) throw new Error('Interpreter options are not supported for this dialect');

    const cap = 128 * 1024, totals = [0, 0], truncated = [false, false];
    let memory, inputOffset = 0;
    const random = new Uint8Array(4096);
    let randomOffset = random.length;
    const response = await fetch(new URL('./assets/tiny/tiny-brainfuck.wasm', self.location.href));
    if (!response.ok) throw new Error(`Could not load brainfuck dialect VM (${response.status})`);
    const { instance } = await WebAssembly.instantiate(await response.arrayBuffer(), {
      ato: {
        read_byte() { return inputOffset < request.input.length ? request.input[inputOffset++] : -1; },
        random_byte() {
          if (randomOffset === random.length) {
            self.crypto.getRandomValues(random);
            randomOffset = 0;
          }
          return random[randomOffset++];
        },
        write(stream, pointer, length) {
          const index = stream - 1;
          const count = Math.min(length, cap - totals[index]);
          truncated[index] ||= count < length;
          if (count) {
            const bytes = new Uint8Array(memory.buffer, pointer, count).slice();
            self.postMessage({ type: index === 0 ? 'stdout' : 'stderr', bytes }, [bytes.buffer]);
            totals[index] += count;
          }
        },
      },
    });
    memory = instance.exports.memory;
    const source = Number(instance.exports.__heap_base.value);
    const jumps = Math.ceil((source + request.code.length) / 4) * 4;
    const required = jumps + 4 * request.code.length;
    const pages = Math.ceil(required / 65536) - memory.buffer.byteLength / 65536;
    if (pages > 0) memory.grow(pages);
    new Uint8Array(memory.buffer, source, request.code.length).set(request.code);
    const code = instance.exports.run(source, request.code.length, jumps, dialect, flags);
    self.postMessage({ type: 'done', code, truncated });
  } catch (error) {
    self.postMessage({ type: 'error', message: String(error) });
  }
};
