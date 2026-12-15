/* Classic, one-request Worker; only the trusted Wasm asset is fetched. */
'use strict';

self.onmessage = async ({ data: request }) => {
  self.onmessage = null;
  const post = self.postMessage.bind(self);
  const limit = 128 * 1024;
  const totals = [0, 0];
  const truncated = [false, false];
  try {
    if (request.language !== 'brainfuck') throw new Error('Unsupported native language');
    if (!(request.code instanceof Uint8Array) || !(request.input instanceof Uint8Array)) {
      throw new Error('Source and stdin must be Uint8Array');
    }
    if (!Array.isArray(request.options) || !Array.isArray(request.programArguments) ||
        [...request.options, ...request.programArguments].some(arg => typeof arg !== 'string' || arg.includes('\0'))) {
      throw new Error('Invalid interpreter options or program arguments');
    }
    // The upstream shell wrapper uses only $1; options would displace its source
    // pathname, so we reject them instead of inventing interpreter flags.
    if (request.options.length) throw new Error('Brainfuck interpreter options are not supported');
    let inputOffset = 0;
    let memory;
    const response = await fetch(new URL('./assets/native-brainfuck.wasm', self.location.href));
    if (!response.ok) throw new Error(`Could not load Brainfuck (${response.status})`);
    const { instance } = await WebAssembly.instantiate(await response.arrayBuffer(), {
      ato: {
        read_byte() { return inputOffset < request.input.length ? request.input[inputOffset++] : -1; },
        write(stream, pointer, length) {
          if (stream !== 1 && stream !== 2) throw new Error('Invalid native output stream');
          const index = stream - 1;
          const count = Math.min(length, limit - totals[index]);
          truncated[index] ||= count < length;
          if (count) {
            const bytes = new Uint8Array(memory.buffer, pointer, count).slice();
            post({ type: index === 0 ? 'stdout' : 'stderr', bytes }, [bytes.buffer]);
            totals[index] += count;
          }
        },
      },
    });
    memory = instance.exports.memory;
    const sourcePointer = Number(instance.exports.__heap_base.value);
    const jumpsPointer = Math.ceil((sourcePointer + request.code.length) / 4) * 4;
    const required = jumpsPointer + request.code.length * 4;
    // Bound workspace before arithmetic crosses the module's 256 MiB limit.
    if (required > 256 * 1024 * 1024) throw new Error('Brainfuck source exceeds native memory limit');
    const pages = Math.ceil(required / 65536) - memory.buffer.byteLength / 65536;
    if (pages > 0) memory.grow(pages);
    new Uint8Array(memory.buffer, sourcePointer, request.code.length).set(request.code);
    const code = instance.exports.run(sourcePointer, request.code.length, jumpsPointer);
    post({ type: 'done', code, truncated });
  } catch (error) {
    post({ type: 'error', message: String(error) });
  }
};
