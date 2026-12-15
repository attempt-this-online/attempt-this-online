importScripts('math-streams.js');

self.onmessage = async ({ data: { language, code, input, options, programArguments } }) => {
  self.onmessage = null;
  const streams = mathStreams();
  try {
    if (language !== 'k_ngn') throw new Error('Unknown math runtime.');
    const module = await mathModule('k_ngn');
    let app, heap, stdinAt = 0;
    const bytes = (p, n) => new Uint8Array(app.memory.buffer, p, n);
    const view = () => new DataView(app.memory.buffer);
    const reserve = (n, alignment = 1) => {
      const p = Math.ceil(heap / alignment) * alignment;
      heap = p + n;
      const pages = Math.ceil((heap - app.memory.buffer.byteLength) / 65536);
      if (pages > 0) app.memory.grow(pages);
      return p;
    };
    class ProcessExit { constructor(code) { this.code = code; } }
    const instance = await WebAssembly.instantiate(module, { env: {
      sin: Math.sin, cos: Math.cos, log: Math.log, exp: Math.exp,
      js_in(p, n) {
        const source = input.subarray(stdinAt, stdinAt + n);
        bytes(p, source.length).set(source);
        stdinAt += source.length;
        return source.length;
      },
      js_out(fd, p, n) { streams.write(fd, bytes(p, n)); },
      js_alloc(n) { return reserve(n >>> 0, 4096); },
      js_time(sec, usec) {
        const now = Date.now(), m = view();
        m.setInt32(sec, Math.floor(now / 1000), true);
        m.setInt32(usec, (now % 1000) * 1000, true);
      },
      js_exit(code) { throw new ProcessExit(code); },
      js_eval() { throw new Error('Host JavaScript is unavailable in browser ngn/k.'); },
    } });
    app = instance.exports;
    heap = Number(app.__heap_base.value);
    const encoder = new TextEncoder();
    const cString = str => {
      const data = encoder.encode(str), p = reserve(data.length + 1);
      bytes(p, data.length + 1).set(data);
      return p;
    };
    const putFile = (name, data) => {
      const fd = app.open(cString(name), 2 | 64, 0); // upstream Linux flags O_RDWR | O_CREAT
      if (fd < 0) throw new Error('Could not set up ngn/k virtual files.');
      const p = reserve(data.length);
      bytes(p, data.length).set(data);
      if (app.write(fd, p, data.length) !== data.length || app.close(fd) !== 0) {
        throw new Error('Could not set up ngn/k virtual files.');
      }
    };
    const path = '/ATO/code.k';
    const source = new Uint8Array(code.length + 1);
    source.set(code);
    source[code.length] = 10; // Original ATO runner appends a newline unconditionally.
    putFile(path, source);
    putFile('/ATO/code', code);
    putFile('/ATO/input', input);
    const args = ['k', ...mathTokens(options), path, ...mathTokens(programArguments)];
    const pointers = [...args.map(cString), 0, cString('PWD=/ATO/context'), 0];
    const argv = reserve(pointers.length * 4, 4), memory = view();
    for (let i = 0; i < pointers.length; i++) memory.setUint32(argv + i * 4, pointers[i], true);
    let status;
    try { status = app.main(args.length, argv); }
    catch (error) {
      if (!(error instanceof ProcessExit)) throw error;
      status = error.code;
    }
    streams.done(status);
  } catch (error) {
    streams.error(error);
  }
};
