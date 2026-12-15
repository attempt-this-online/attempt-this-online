import { normalize, forward } from './request.mjs';

const asset = path => new URL('./' + path, import.meta.url);
const pins = {
  node: [86166384, 'b2d48bfb33c8fc7306dea08b8e6c035efd1eeaa78e50c6f7c4c2c147717a8703'],
  deno: [87971176, 'f09244447cc8b457198f4979fd1533b7ad6d65816ac5260aecbe8d1d508e12a5'],
};
const prepare = `mkdir -p /ATO
mount -t tmpfs -o size=32m,nodev,nosuid tmpfs /ATO
cp /ato-stage/code /ato-stage/input /ato-stage/options /ato-stage/arguments /ATO/
mkdir /ATO/context
chown 1000:1000 /ATO/context
if [ "$1" = deno ]; then mkdir /ATO/deno; chown 1000:1000 /ATO/deno; fi
if [ "$1" = factor ]; then mkdir /ATO/tmp; chown 1000:1000 /ATO/tmp; fi`;
const restoreStdin = 'exec "$@" </ATO/input';
const envPath = '/pinned-runtime:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin';

async function pinnedFile(path, size, digest) {
  const response = await fetch(asset(path), { redirect: 'error' });
  if (!response.ok || response.headers.get('Content-Length') !== String(size) || !response.body) {
    throw Error('Unexpected pinned executable response');
  }
  const image = new Uint8Array(size);
  const reader = response.body.getReader();
  let length = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (value.length > size - length) throw Error('Pinned executable exceeds its receipt');
      image.set(value, length);
      length += value.length;
    }
  } finally { await reader.cancel(); reader.releaseLock(); }
  if (length !== size) throw Error('Truncated pinned executable');
  const hash = [...new Uint8Array(await crypto.subtle.digest('SHA-256', image))]
    .map(byte => byte.toString(16).padStart(2, '0')).join('');
  if (hash !== digest) throw Error('Pinned executable digest mismatch');
  return image;
}

async function factorFiles(binary) {
  const { default: files } = await import('./factor-files.json', { with: { type: 'json' } });
  let packed, index;
  for (const { path, size, sha256 } of files) {
    const bytes = await pinnedFile('factor/' + path, size, sha256);
    if (path === 'factor/vocabularies.bin') { packed = bytes; continue; }
    if (path === 'factor/vocab-index.json') {
      index = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
      continue;
    }
    const target = '/' + path;
    if (target !== '/box64') binary.mkdirp(target.slice(0, target.lastIndexOf('/')), { mode: 0o755 });
    binary.writeFile(target, bytes, { mode: path === 'box64' || path === 'factor/factor' ? 0o555 : 0o444 });
  }
  if (!packed || !index) throw Error('Missing Factor vocabulary assets');
  let offset = 0;
  for (const [path, [start, size]] of Object.entries(index)) {
    if (!/^(core|basis|extra|work)\//.test(path) || path.split('/').some(part => !part || part === '..' || part === '.') ||
        start !== offset || !Number.isSafeInteger(size) || size < 0 || size > packed.length - offset) {
      throw Error('Invalid pinned Factor vocabulary index');
    }
    const target = '/factor/' + path;
    binary.mkdirp(target.slice(0, target.lastIndexOf('/')), { mode: 0o755 });
    binary.writeFile(target, packed.subarray(start, start + size), { mode: 0o444 });
    offset += size;
  }
  if (offset !== packed.length) throw Error('Unexpected trailing Factor vocabulary bytes');
}

async function runtimeFiles(language, binary) {
  if (language === 'factor') {
    await factorFiles(binary);
  } else if (language === 'sbcl') {
    const { default: files } = await import('./sbcl-files.json', { with: { type: 'json' } });
    for (const { path, size, sha256, mode } of files) {
      const target = path === 'bin/sbcl' ? '/sbcl' : '/' + path;
      if (target !== '/sbcl') binary.mkdirp(target.slice(0, target.lastIndexOf('/')), { mode: 0o755 });
      binary.writeFile(target, await pinnedFile('sbcl/' + path, size, sha256), { mode: mode & 0o555 });
    }
  } else {
    binary.writeFile('/' + language, await pinnedFile(language + '-aarch64', ...pins[language]), { mode: 0o555 });
  }
}

export async function run(data, emit) {
  const req = normalize(data); // fail before selecting or fetching runtime assets
  const { default: enabled } = await import('./enabled.json', { with: { type: 'json' } });
  if (!enabled.includes(req.language)) throw Error('Unkernel language not staged');
  if (!self.crossOriginIsolated || typeof WebAssembly.Suspending !== 'function' ||
      typeof WebAssembly.promising !== 'function') throw Error('Unkernel requires cross-origin isolation and Wasm JSPI');
  const { createKernel, MemoryFs } = await import('./sdk/dist/web.mjs');
  const binary = new MemoryFs();
  await runtimeFiles(req.language, binary);
  const payload = new MemoryFs({ code: req.code, input: req.input, options: req.optionsFile, arguments: req.argumentsFile });
  const vm = await createKernel({
    distro: String(asset('debian.erofs')), cpus: 1, worker: false, memoryMiB: 384, memoryFallbackMiB: [],
    // No net, disks, snapshot, optional devices or exposed guest server. The caller owns Worker.terminate().
  });
  try {
    if (vm.net || vm.stats().net || vm.stats().cpus !== 1) throw Error('Unexpected guest device configuration');
    await vm.mount('/pinned-runtime', binary, { readOnly: true, timeout: 12000 });
    await vm.mount('/ato-stage', payload, { readOnly: true, timeout: 12000 });
    const setup = await vm.exec('/bin/sh', ['-eu', '-c', prepare, 'ato-setup', req.language], {
      user: 'root', timeout: 10000, maxBuffer: 4096,
    });
    if (setup.exitCode !== 0) throw Error(`Could not prepare /ATO: ${setup.stderr.trim()}`);
    const fixed = req.language === 'deno' ? ['run', '-A'] : [];
    const script = req.language === 'sbcl' ? ['--script', '/ATO/code'] : ['/ATO/code'];
    const runtime = req.language === 'factor' ? ['/pinned-runtime/box64', '/pinned-runtime/factor/factor'] : [req.language];
    const command = [...runtime, ...fixed, ...req.options, ...script, ...req.programArguments];
    const env = { PATH: envPath };
    if (req.language === 'deno') env.DENO_DIR = '/ATO/deno';
    if (req.language === 'sbcl') env.SBCL_HOME = '/pinned-runtime/lib/sbcl';
    if (req.language === 'factor') Object.assign(env, {
      TMPDIR: '/ATO/tmp', LC_ALL: 'C', BOX64_LOG: '0', BOX64_NOBANNER: '1',
      BOX64_LD_LIBRARY_PATH: '/pinned-runtime/amd64', LD_LIBRARY_PATH: '/pinned-runtime/native',
    });
    // "$@" preserves discrete argv, and the original stdin redirect opens the regular guest file.
    const child = await vm.spawn('/bin/sh', ['-c', restoreStdin, 'ato-stdin', ...command], {
      user: 'user', cwd: '/ATO/context', env, pty: false, timeout: 10000,
    });
    const results = await Promise.all([
      forward(child.stdout, 'stdout', emit), forward(child.stderr, 'stderr', emit), child.ended, child.stdin.close(),
    ]);
    const [stdoutTruncated, stderrTruncated, ended] = results;
    let code;
    if (ended.type === 'exit') code = ended.code;
    else if (ended.type === 'signal') code = 128 + ended.signal;
    else throw Error(`Guest process did not report an exit (${ended.type})`);
    return { type: 'done', code, truncated: [stdoutTruncated, stderrTruncated] };
  } finally {
    vm.stop();
    await vm.exited;
  }
}
