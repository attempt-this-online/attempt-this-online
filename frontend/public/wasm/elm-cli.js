importScripts('wasi-host.js');

// Browser adaptation of elm-line 1.1.0 (Conor O'Brien, ISC).
const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { ignoreBOM: true });
const boilerplate = 'module Main exposing (main)\n\nimport Interact\n\n-- imported code\n';
const project = '/ATO/context';
const home = '/ATO/elm-home';
const limit = 128 * 1024;

// Node readline recognizes CRLF, LF and bare CR; no extra line at EOF.
function* lines(text) {
  const newline = /\r\n|[\r\n]/g;
  let pos = 0;
  for (let match; (match = newline.exec(text));) {
    yield text.slice(pos, match.index);
    pos = newline.lastIndex;
  }
  if (pos < text.length) yield text.slice(pos);
}

function runElm(program, input, stdout, finish, fail) {
  // Match Node's idle exit: outgoing ports defer their callbacks, and Elm
  // Process.sleep / Time.every keep the run alive. The caller owns termination.
  const timeout = self.setTimeout.bind(self), clear = self.clearTimeout.bind(self);
  const interval = self.setInterval.bind(self), clearInterval = self.clearInterval.bind(self);
  const pending = new Set();
  let initialized = false;
  const checkDone = () => { if (initialized && !pending.size) finish(0); };
  const dispatch = (callback, args) => {
    try { callback(...args); checkDone(); }
    catch (error) { fail(error); }
  };
  self.setTimeout = (callback, delay, ...args) => {
    const id = timeout(() => { pending.delete(id); dispatch(callback, args); }, delay);
    pending.add(id);
    return id;
  };
  self.clearTimeout = id => { pending.delete(id); clear(id); };
  self.setInterval = (callback, delay, ...args) => {
    const id = interval(() => dispatch(callback, args), delay);
    pending.add(id);
    return id;
  };
  self.clearInterval = id => { pending.delete(id); clearInterval(id); };

  // The trusted bundled Elm kernels use these globals on a browser but the
  // original Node CLI has neither. In particular do not enable HTTP requests.
  self.XMLHttpRequest = undefined;
  self.FileReader = undefined;
  const url = URL.createObjectURL(new Blob([program], { type: 'text/javascript' }));
  try { importScripts(url); }
  finally { URL.revokeObjectURL(url); }
  const { ports } = self.Elm.Main.init();
  const source = lines(decoder.decode(input));
  if (!ports?.put) throw new Error('Main does not have a put port for elm-line output.');
  let evaluating = false;
  function send() {
    if (evaluating) return;
    const line = source.next();
    if (line.done) return;
    if (!ports.get) throw new Error('Main does not have a get port for elm-line input.');
    evaluating = true;
    ports.get.send(line.value);
  }
  ports.put.subscribe(data => {
    stdout(data);
    evaluating = false;
    send();
  });
  send();
  initialized = true;
  checkDone();
}

self.onmessage = async ({ data: { language, code, input, options, programArguments } }) => {
  self.onmessage = null;
  if (language !== 'elm') {
    self.postMessage({ type: 'error', message: 'Unknown Elm runtime.' });
    return;
  }
  let settled = false;
  const truncated = [false, false], used = [0, 0], fill = [0, 0];
  const buffers = [new Uint8Array(4096), new Uint8Array(4096)];
  function flush(i) {
    if (!fill[i]) return;
    const bytes = buffers[i].slice(0, fill[i]);
    fill[i] = 0;
    self.postMessage({ type: i ? 'stderr' : 'stdout', bytes }, [bytes.buffer]);
  }
  function write(i, bytes) {
    if (settled) return;
    const size = Math.min(bytes.length, limit - used[i]);
    if (size < bytes.length) truncated[i] = true;
    used[i] += size;
    for (let pos = 0; pos < size;) {
      const n = Math.min(size - pos, buffers[i].length - fill[i]);
      buffers[i].set(bytes.subarray(pos, pos + n), fill[i]);
      fill[i] += n;
      pos += n;
      if (fill[i] === buffers[i].length) flush(i);
    }
  }
  function done(status) {
    if (settled) return;
    settled = true;
    flush(0);
    flush(1);
    self.postMessage({ type: 'done', code: status, truncated });
  }
  function fail(error) {
    write(1, encoder.encode(`[elm-line] ${error instanceof Error ? error.message : String(error)}\n`));
    done(1);
  }
  // elm-line interprets the first option (if supplied) as a file, not a
  // compiler switch. Subsequent argv entries are ignored by upstream main.js.
  const filename = options.length ? options[0].split('\0', 1)[0] : '/ATO/code';
  if (!filename) {
    write(1, encoder.encode('[elm-line] No file name given\n'));
    done(2);
    return;
  }
  try {
    const localFiles = new Map([
      ['/ATO/code', code], ['/ATO/input', input],
      ['/ATO/options', encoder.encode(options.map(x => x + '\0').join(''))],
      ['/ATO/arguments', encoder.encode(programArguments.map(x => x + '\0').join(''))],
    ]);
    const path = [];
    for (const name of (filename.startsWith('/') ? filename : `${project}/${filename}`).split('/')) {
      if (name === '..') path.pop();
      else if (name && name !== '.') path.push(name);
    }
    const source = filename.endsWith('/') ? undefined : localFiles.get('/' + path.join('/'));
    if (!source) throw new Error(`Could not read source file ${JSON.stringify(filename)}.`);
    const assets = new URL('./assets/elm/', self.location.href);
    async function read(name) {
      const response = await fetch(new URL(name, assets), { redirect: 'error' });
      if (!response.ok) throw new Error(`Could not load ${name} (${response.status}).`);
      return response;
    }
    const [module, archive] = await Promise.all([
      read('elm-0.19.1.wasm').then(r => r.arrayBuffer()).then(WebAssembly.compile),
      read('packages.json').then(r => r.json()),
    ]);
    const files = new Map(archive.map(([name, value]) => [name, Uint8Array.from(atob(value), chr => chr.charCodeAt(0))]));
    files.set(`${project}/src/Main.elm`, encoder.encode(boilerplate + decoder.decode(source)));
    let diagnostics = false;
    const result = await runWasi(module, {
      args: ['elm', 'make', '--output', 'compiled.js', 'src/Main.elm', '--optimize'],
      cwd: project, files, directories: ['/tmp'],
      env: ['PWD=' + project, 'HOME=' + home, 'ELM_HOME=' + home, 'TMPDIR=/tmp', 'LANG=C.UTF-8', 'TZ=UTC'],
      write(fd, bytes) {
        if (fd !== 2 || !bytes.length) return; // Upstream discards compiler stdout.
        if (!diagnostics) write(1, encoder.encode('[elm-line] Error while building:\n'));
        diagnostics = true;
        write(1, bytes);
      },
    });
    if (result.code || diagnostics) { done(1); return; }
    const program = result.readFile(`${project}/compiled.js`);
    if (!program) throw new Error('Elm did not generate JavaScript.');
    runElm(program, input, data => {
      // Elm put is a String port. Encode only as much as can reach the cap.
      const remaining = limit - used[0];
      if (data.length > remaining) truncated[0] = true;
      write(0, encoder.encode(data.slice(0, remaining) + '\n'));
      flush(0);
    }, done, fail);
  } catch (error) {
    fail(error);
  }
};
