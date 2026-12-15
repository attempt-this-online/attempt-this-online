/* global importScripts, loadPyodide, runWasiSync */
'use strict';

importScripts('wasi-host.js');

const outputLimit = 128 * 1024;
const pipeLimit = 8 * 1024 * 1024;
const cwd = '/ATO/context';
const base = new URL('./assets/yaml/', self.location.href);

function output(type) {
  const buffer = new Uint8Array(4096);
  let used = 0, total = 0;
  const sink = {
    truncated: false,
    flush() {
      if (!used) return;
      const bytes = buffer.slice(0, used);
      self.postMessage({ type, bytes }, [bytes.buffer]);
      used = 0;
    },
    write(bytes) {
      const take = Math.min(bytes.length, outputLimit - total);
      sink.truncated ||= take < bytes.length;
      total += take;
      for (let offset = 0; offset < take;) {
        const n = Math.min(take - offset, buffer.length - used);
        buffer.set(bytes.subarray(offset, offset + n), used);
        used += n;
        offset += n;
        if (used === buffer.length) sink.flush();
      }
      return bytes.length;
    },
  };
  return sink;
}

async function asset(url) {
  const response = await fetch(url, { redirect: 'error' });
  if (!response.ok) throw new Error(`Could not load ${url} (${response.status}).`);
  return response;
}

self.onmessage = async ({ data: { language, code, input, options, programArguments } }) => {
  self.onmessage = null;
  const streams = [output('stdout'), output('stderr')];
  try {
    if (language !== 'yq') throw new Error('Unknown YAML runtime.');
    const indexURL = new URL('../pyodide-0.27.7/', base).href;
    importScripts(`${indexURL}pyodide.js`);
    const [py, module, wheels, bridge] = await Promise.all([
      loadPyodide({ indexURL, jsglobals: Object.freeze(Object.create(null)) }),
      asset(new URL('../wasi/jq.wasm', base)).then(async response => WebAssembly.compile(await response.arrayBuffer())),
      asset(new URL('wheels.json', base)).then(response => response.json()),
      asset(new URL('bridge.py', base)).then(response => response.text()),
    ]);
    await py.loadPackage(wheels.map(name => new URL(name, base).href), {
      messageCallback: () => {}, errorCallback: () => {},
    });
    py.setStdout({ write: streams[0].write });
    py.setStderr({ write: streams[1].write });
    let inputOffset = 0;
    py.setStdin({ read(target) {
      const bytes = input.subarray(inputOffset, inputOffset + target.length);
      target.set(bytes);
      inputOffset += bytes.length;
      return bytes.length;
    } });
    py.FS.mkdirTree(cwd);
    py.FS.writeFile('/ATO/code', code);
    py.FS.writeFile('/ATO/input', input);

    // Only Python's yq adapter calls this, and it always instantiates the same
    // checked jq module. jq gets a fresh in-memory VFS, not a host shell.
    py.globals.set('launch_jq', (argv, capture, hasInput) => {
      const args = argv.toJs();
      if (args[0] !== 'jq') throw new Error('Only jq can be invoked.');
      const files = new Map(['/ATO/code', '/ATO/input'].map(path => [path, py.FS.readFile(path)]));
      let pipe, used = 0;
      if (capture) py.FS.writeFile('/ato-jq-stdout', new Uint8Array());
      try {
        const { code: status } = runWasiSync(module, {
          args, cwd, files, directories: ['/tmp'],
          stdin: hasInput ? py.FS.readFile('/ato-jq-stdin') : new Uint8Array(),
          env: ['PWD=' + cwd, 'HOME=' + cwd, 'TMPDIR=/tmp', 'LANG=C.UTF-8', 'TZ=UTC'],
          write(fd, bytes) {
            if ((fd === 1 && capture) || (fd === 2 && capture === 2)) {
              if (bytes.length > pipeLimit - used) throw new Error('jq output exceeds the 8 MiB browser conversion limit');
              if (!bytes.length) return;
              pipe ??= new Uint8Array(pipeLimit);
              pipe.set(bytes, used);
              used += bytes.length;
            } else {
              streams[fd - 1].write(bytes);
            }
          },
        });
        if (pipe) py.FS.writeFile('/ato-jq-stdout', pipe.subarray(0, used));
        return status;
      } finally {
        if (hasInput) py.FS.unlink('/ato-jq-stdin');
      }
    });
    const tokens = list => list.flatMap(arg => arg.split('\0'));
    py.globals.set('argv', ['yq', ...tokens(options), '-f', '/ATO/code', ...tokens(programArguments)]);
    py.runPython(bridge);
    streams.forEach(stream => stream.flush());
    self.postMessage({ type: 'done', code: py.globals.get('exit_code'), truncated: streams.map(stream => stream.truncated) });
  } catch (error) {
    streams.forEach(stream => stream.flush());
    self.postMessage({ type: 'error', message: error instanceof Error ? error.message : String(error) });
  }
};
