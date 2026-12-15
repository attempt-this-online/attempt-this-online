/* Offline Rscript adapter for the pinned upstream WebR 0.6.1 executable. */
const assets = new URL('./assets/webr/', self.location.href);
const assetNames = new Set(['R.js', 'R.wasm', 'libRblas.so', 'libRlapack.so', 'parallel.bin.gz']);
const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });

function assetUrl(name) {
  if (!assetNames.has(name)) throw new Error('Unknown bundled R asset');
  return new URL(name, assets).href;
}

const assetUrls = new Set([...assetNames].map(assetUrl));
const nativeFetch = self.fetch.bind(self);
function fetchAsset(url) {
  if (!assetUrls.has(url)) throw new Error('Only bundled R assets can be fetched');
  return nativeFetch(url, { credentials: 'omit', redirect: 'error' });
}

function output(type) {
  const cap = 128 * 1024;
  const chunk = new Uint8Array(4096);
  let length = 0;
  let total = 0;
  let truncated = false;
  function flush() {
    if (!length) return;
    const bytes = chunk.slice(0, length);
    length = 0;
    postMessage({ type, bytes }, [bytes.buffer]);
  }
  function write(byte) {
    if (byte === null) return flush();
    if (total === cap) { truncated = true; return; }
    total++;
    chunk[length++] = byte;
    if (length === chunk.length) flush();
  }
  return { write, flush, get truncated() { return truncated; } };
}

// Translate Rscript's front-end arguments, then let R parse its own flags and
// execute the script using its normal batch path (not source() or a JS eval).
function cli(options, programArguments) {
  const args = [...options, '/ATO/code', ...programArguments];
  if (args[0].startsWith('--')) {
    const split = args[0].split(/[ \t]+/).filter(Boolean);
    if (split.length > 1) args.splice(0, 1, ...split);
  }
  const native = ['--no-echo', '--no-restore'];
  let i = 0, expression = false, verbose = false, defaultPackages;
  while (i < args.length) {
    const option = args[i];
    if (option === '-e') {
      expression = true;
      if (++i === args.length) throw new Error('-e not followed by an expression');
      native.push('-e', args[i++]);
    } else if (expression || !option.startsWith('--')) break;
    else {
      i++;
      if (option === '--verbose') verbose = true;
      else if (option.startsWith('--default-packages=')) defaultPackages = option.slice(19);
      else native.push(option);
    }
  }
  if (!expression) native.push(`--file=${args[i++]}`);
  if (i < args.length) native.push('--args', ...args.slice(i));
  return { native, verbose, defaultPackages };
}

async function parallelImage() {
  const response = await fetchAsset(assetUrl('parallel.bin.gz'));
  if (!response.ok || !response.body) throw new Error('Could not load bundled R parallel package');
  return new Response(response.body.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
}

function installImage(fs, image) {
  const bytes = new Uint8Array(image);
  const records = new DataView(image);
  let offset = 0;
  while (offset < bytes.length) {
    const nameSize = records.getUint32(offset, true);
    const size = records.getUint32(offset + 4, true);
    offset += 8;
    const path = decoder.decode(bytes.subarray(offset, offset + nameSize));
    offset += nameSize;
    if (offset + size > bytes.length) throw new Error('Invalid bundled R package');
    fs.mkdirTree(path.slice(0, path.lastIndexOf('/')));
    fs.writeFile(path, bytes.subarray(offset, offset + size));
    offset += size;
  }
}

function snapshotLibraries(fs, root, libraries) {
  for (const name of fs.readdir(root)) {
    if (name === '.' || name === '..') continue;
    const path = `${root}/${name}`;
    const stat = fs.lstat(path);
    if (fs.isDir(stat.mode)) snapshotLibraries(fs, path, libraries);
    else if (fs.isFile(stat.mode) && name.endsWith('.so') && name !== 'webr.so') {
      libraries.set(path, fs.readFile(path));
    }
  }
}

self.onmessage = async ({ data: { language, code, input, options, programArguments } }) => {
  self.onmessage = null;
  const stdout = output('stdout');
  const stderr = output('stderr');
  let finished = false;
  function terminate(result) {
    if (finished) return;
    finished = true;
    stdout.flush();
    stderr.flush();
    postMessage(result);
    self.close();
  }
  const fail = err => terminate({ type: 'error', message: String(err?.message || err) });
  try {
    if (language !== 'r') throw new Error('Unexpected WebR catalog ID');
    const { native, verbose, defaultPackages } = cli(options, programArguments);
    const libraries = new Map();
    const [image] = await Promise.all([
      parallelImage(),
      ...['libRblas.so', 'libRlapack.so'].map(async name => {
        const response = await fetchAsset(assetUrl(name));
        if (!response.ok) throw new Error(`Could not load bundled R library ${name}`);
        libraries.set(name, new Uint8Array(await response.arrayBuffer()));
      }),
    ]);
    let inputOffset = 0;
    const rPath = '/usr/lib/R/bin/exec/R';
    // The adapted glue uses fetchAsset for pinned data. Disable socket and XHR
    // facilities in this worker rather than proxying to the containing page.
    self.fetch = fetchAsset;
    self.XMLHttpRequest = undefined;
    self.WebSocket = undefined;
    self.addEventListener('unhandledrejection', event => { event.preventDefault(); fail(event.reason); });
    self.Module = {
      thisProgram: rPath,
      noInitialRun: true,
      noImageDecoding: true, noAudioDecoding: true, noWasmDecoding: true,
      locateFile: assetUrl,
      fetchAsset,
      hasBundledLibrary: name => libraries.has(name),
      readBundledLibrary(name, async) {
        const bytes = libraries.get(name);
        return async ? Promise.resolve(bytes) : bytes;
      },
      rejectHostEval() {
        const { _Rf_error, allocateUTF8OnStack } = self.Module;
        _Rf_error(allocateUTF8OnStack('Network and host JavaScript are unavailable in browser R'));
      },
      isSessionCleanup: command => /^rm -Rf '\/ATO\/tmp\/Rtmp[A-Za-z0-9]{6}'$/.test(command),
      preRun: [() => {
        const { FS, ENV } = self.Module;
        FS.mkdirTree('/ATO/context');
        FS.mkdirTree('/ATO/tmp');
        FS.writeFile('/ATO/code', code);
        FS.writeFile('/ATO/input', input);
        FS.chdir('/ATO/context');
        Object.assign(ENV, {
          TMPDIR: '/ATO/tmp', HOME: '/ATO/context', PWD: '/ATO/context', R_HOME: '/usr/lib/R',
          R_ENABLE_JIT: '0', LANG: 'C.UTF-8', TZ: 'UTC',
        });
        if (defaultPackages !== undefined) ENV.R_DEFAULT_PACKAGES = defaultPackages;
        installImage(FS, image);
      }],
      stdin: () => inputOffset < input.length ? input[inputOffset++] : null,
      stdout: stdout.write, stderr: stderr.write,
      print: text => { for (const byte of encoder.encode(`${text}\n`)) stdout.write(byte); },
      printErr: text => { for (const byte of encoder.encode(`${text}\n`)) stderr.write(byte); },
      webr: {
        handleEvents() {}, setPrompt() {}, resolveInit() {}, dataViewer() {},
        readConsole() {
          if (inputOffset >= input.length) return 0;
          // WebR's Rstd_ReadConsole copies and frees a NUL-terminated line.
          const start = inputOffset;
          while (inputOffset < input.length && inputOffset - start < 4095) {
            if (input[inputOffset++] === 10) break;
          }
          const line = input.subarray(start, inputOffset);
          const { _malloc } = self.Module;
          const pointer = _malloc(line.length + 1);
          self.Module.HEAPU8.set(line, pointer);
          self.Module.HEAPU8[pointer + line.length] = 0;
          return pointer;
        },
      },
      onRuntimeInitialized() {
        try {
          const { FS, callMain } = self.Module;
          snapshotLibraries(FS, '/usr/lib/R', libraries);
          if (verbose) self.Module.printErr(`running\n  '${rPath} ${native.join(' ')}'\n`);
          const status = callMain(native);
          if (!Number.isInteger(status)) throw new Error('R did not return an exit status');
          terminate({ type: 'done', code: status, truncated: [stdout.truncated, stderr.truncated] });
        } catch (error) { fail(error); }
      },
      onAbort: fail,
    };
    importScripts(assetUrl('R.js'));
  } catch (error) { fail(error); }
};
