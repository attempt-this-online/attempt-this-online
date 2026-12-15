/* The ATO subprocess boundary is a disposable Worker plus a private Wasm filesystem. */
const ROOT = new URL('./assets/beam/', self.location.href);
const outputLimit = 128 * 1024;
const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });

async function getAsset(name) {
  const response = await fetch(new URL(name, ROOT), { credentials: 'omit', redirect: 'error' });
  if (!response.ok) throw new Error(`Could not load BEAM asset ${name} (${response.status})`);
  return response;
}

async function getImage(name) {
  const response = await getAsset(name);
  return new Response(response.body.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
}

function mountFiles(mod, image) {
  const bytes = new Uint8Array(image);
  const view = new DataView(image);
  for (let offset = 0; offset < bytes.length;) {
    const pathLength = view.getUint32(offset, true);
    const size = view.getUint32(offset + 4, true);
    const start = offset + 8 + pathLength;
    if (!pathLength || start + size > bytes.length) throw new Error('Invalid BEAM filesystem image');
    const path = decoder.decode(bytes.subarray(offset + 8, start));
    if (!path.startsWith('/') || path.split('/').includes('..')) throw new Error('Invalid BEAM asset path');
    mod.FS_mkdirTree(path.substring(0, path.lastIndexOf('/')) || '/');
    mod.FS_createDataFile(path, null, bytes.subarray(start, start + size), true, true, true);
    offset = start + size;
  }
}

function cli(language, options, args) {
  if ([...options, ...args].some(arg => arg.includes('\0'))) throw new Error('Arguments cannot contain NUL');
  if (language === 'erlang') {
    // Escript's native launcher strips option dashes before entering escript:start/1.
    if (options.some(arg => !['-c', '-i', '-s'].includes(arg))) {
      throw new Error('The Erlang browser runtime supports escript options -c, -i and -s');
    }
    return ['-run', 'escript', 'start', ...options.map(option => option.slice(1)),
      '-extra', '/ATO/code', ...args];
  }
  if (language === '05ab1e') return ['-escript', 'main', 'osabie_escript', '-run', 'escript', 'start', '-extra', '/bin/osabie',
    ...options, '/ATO/code', ...args];
  if (language === 'elixir') {
    const withValue = new Set(['-pa', '-pz', '-e', '--eval', '-r', '-pr', '-S']);
    const single = new Set(['--', '--help', '-h', '--short-version', '--version', '-v', '--no-halt',
      '--color', '--no-color']);
    for (let index = 0; index < options.length; index++) {
      const option = options[index];
      if (withValue.has(option) && index + 1 < options.length) index++;
      else if (!single.has(option)) throw new Error(`Unsupported Elixir CLI option: ${option}`);
      if (option === '--' || option === '-S') break;
    }
    return ['-s', 'elixir', 'start_cli', '-extra', ...options, '/ATO/code', ...args];
  }
  throw new Error(`Unsupported BEAM language: ${language}`);
}

self.onmessage = async ({ data: { language, code, input, options, programArguments } }) => {
  self.onmessage = null;
  const sizes = [0, 0];
  const truncated = [false, false];
  const buffers = [new Uint8Array(16384), new Uint8Array(16384)];
  const buffered = [0, 0];
  let flushTimer;
  let done = false;
  function flush(stream) {
    const capacity = buffered[stream];
    if (!capacity) return;
    const bytes = buffers[stream].slice(0, capacity);
    buffered[stream] = 0;
    self.postMessage({ type: stream ? 'stderr' : 'stdout', bytes }, [bytes.buffer]);
  }
  function flushBoth() {
    clearTimeout(flushTimer);
    flushTimer = undefined;
    flush(0);
    flush(1);
  }
  function finish(data) {
    if (!done) {
      done = true;
      flushBoth();
      self.postMessage(data);
      self.close();
    }
  }
  function write(fd, bytes) {
    if (done) return;
    const stream = fd === 1 ? 0 : 1;
    const length = Math.min(outputLimit - sizes[stream], bytes.length);
    if (length < bytes.length) truncated[stream] = true;
    sizes[stream] += length;
    const buffer = buffers[stream];
    for (let offset = 0; offset < length;) {
      const count = Math.min(buffer.length - buffered[stream], length - offset);
      buffer.set(bytes.subarray(offset, offset + count), buffered[stream]);
      offset += count;
      buffered[stream] += count;
      if (buffered[stream] === buffer.length) flush(stream);
    }
    if (length && flushTimer === undefined) flushTimer = setTimeout(flushBoth, 12);
  }
  try {
    if (!self.crossOriginIsolated || typeof SharedArrayBuffer !== 'function') {
      throw new Error('BEAM Wasm requires a cross-origin-isolated page');
    }
    const command = cli(language, options, programArguments);
    const [{ default: createBeam }, otpImage, elixirImage, osabie] = await Promise.all([
      import(new URL('beam.emu.mjs', ROOT).href),
      getImage('otp.bin.gz'),
      language === 'erlang' ? null : getImage('elixir.bin.gz'),
      language === '05ab1e' ? getAsset('osabie').then(response => response.arrayBuffer()) : null,
    ]);
    await createBeam({
      wasmMemory: new WebAssembly.Memory({ initial: 1024, maximum: 4096, shared: true }),
      arguments: ['-S', '1:1', '--', '-root', '/', '-bindir', '/bin', '-progname', language,
        '-home', '/home/web_user', '-boot', '/vm', '-noshell', ...command],
      preRun: [mod => {
        Object.assign(mod.ENV, {
          BINDIR: '/bin', EMU: 'beam', HOME: '/home/web_user', USER: 'web_user', LOGNAME: 'web_user',
          COLUMNS: '80', LINES: '24', LANG: 'C.UTF-8', PWD: '/ATO/context',
        });
        mountFiles(mod, otpImage);
        if (elixirImage) mountFiles(mod, elixirImage);
        for (const dir of ['/ATO/context', '/bin', '/etc', '/home/web_user']) mod.FS_mkdirTree(dir);
        mod.FS_createDataFile('/ATO/code', null, code, true, true, true);
        mod.FS_createDataFile('/ATO/input', null, input, true, true, true);
        mod.useAtoContext();
        if (osabie) mod.FS_createDataFile('/bin/osabie', null, new Uint8Array(osabie), true, false, true);
      }],
      onExit: code => finish({ type: 'done', code, truncated }),
      onAbort: message => finish({ type: 'error', message: `BEAM aborted: ${String(message)}` }),
      print: text => write(1, encoder.encode(`${text}\n`)),
      printErr: text => write(2, encoder.encode(`${text}\n`)),
      onTtyChunk: write,
    });
  } catch (error) {
    finish({ type: 'error', message: String(error.message ?? error) });
  }
};
