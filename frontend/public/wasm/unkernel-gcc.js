/* Private Bookworm ARM64 GNU compiler profile. The ATO API owns the 60s timeout and Stop. */
'use strict';

const KIB = 1024;
const MIB = 1024 * KIB;
const STREAM_CAP = 128 * KIB;
const SOURCE_CAP = 128 * KIB;
const ARG_CAP = 16 * KIB;
const DISK_READ_CAP = 192 * MIB;
const RANGE_CAP = 4 * MIB;
const assets = new URL('./assets/unkernel-gcc/', self.location.href);
const asset = path => new URL(path, assets);
const root = '/mnt/ato-gnu';
const opt = {user: 'root', timeout: 12000};
const encode = new TextEncoder();
const rawFetch = self.fetch.bind(self);
const send = self.postMessage.bind(self);
const own = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);
const runner = Object.freeze({
  "gdc": {
    "size": 163,
    "sha256": "3af61b144da55b1f8ca9a648bd79e4a6d72dd475f75ec4e35ca431a1eb8dd062"
  },
  "gnat": {
    "size": 172,
    "sha256": "7ff395f3b6a82716c052f3b0c3ca229e3faf9fe368216596b1e4b8a1bac14002"
  },
  "go_gcc": {
    "size": 167,
    "sha256": "be8b4ac43120ed892906c29a71129c8ec5914facd29615eb64ef636cd1c62d28"
  }
});
const disks = new Map([
  [asset('distro-15c80aff5089bf6cbcd82964bcecafa1bea5086aa526170bcbd4974b947cdf78.erofs').pathname, 77791232],
  [asset('root-2813d59c249a8745833c08fb94cb5029a6b60cc6e936e70aadde2ff27cd3d46d.ext4').pathname, 1342177280],
]);
const kernel = asset('sdk/dist/unkernel.wasm');

// Do not let TextEncoder silently replace unpaired UTF-16 surrogates. Keep this
// check compatible with engines that do not yet implement String.isWellFormed.
function wellFormedArg(value) {
  for (let i = 0; i < value.length; i++) {
    const unit = value.charCodeAt(i);
    if (unit >= 0xd800 && unit <= 0xdbff) {
      const next = value.charCodeAt(++i);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return false;
    } else if (unit >= 0xdc00 && unit <= 0xdfff) {
      return false;
    }
  }
  return true;
}

function argvBytes(values, remaining) {
  if (!Array.isArray(values) || values.length > 128) throw new Error('Too many GNU arguments');
  const parts = [];
  let length = 0;
  for (const arg of values) {
    if (typeof arg !== 'string' || arg.length > remaining || arg.includes('\0') || !wellFormedArg(arg)) {
      throw new Error('Invalid GNU argument');
    }
    const bytes = encode.encode(arg);
    length += bytes.length + 1;
    if (length > remaining) throw new Error('GNU arguments exceed 16 KiB');
    parts.push(bytes);
  }
  const result = new Uint8Array(length);
  let offset = 0;
  for (const part of parts) {
    result.set(part, offset);
    offset += part.length + 1;
  }
  return result;
}

function checkRequest(data) {
  if (!data || typeof data.language !== 'string' || !own(runner, data.language) ||
      !(data.code instanceof Uint8Array) || !(data.input instanceof Uint8Array)) {
    throw new Error('Invalid GNU browser request');
  }
  if (data.code.length > SOURCE_CAP || data.input.length > SOURCE_CAP) throw new Error('GNU source or stdin exceeds 128 KiB');
  if (!Number.isFinite(data.timeout) || data.timeout <= 0 || data.timeout > 60) throw new Error('GNU timeout must be at most 60 seconds');
  const options = argvBytes(data.options, ARG_CAP);
  return {options, args: argvBytes(data.programArguments, ARG_CAP - options.length)};
}

// Scope every engine fetch to the locked byte ranges and one kernel. The published
// files are verified at staging; the browser checks range geometry, not a whole-disk digest.
function restrictedFetch(signal) {
  let charged = 0;
  let requests = 0;
  const validators = new Map();
  return async (input, init = {}) => {
    const url = new URL(input, assets);
    if (url.origin !== assets.origin || url.username || url.password || url.hash ||
        !['GET', undefined].includes(init.method)) throw new Error('Unexpected GNU asset request');
    const size = disks.get(url.pathname);
    if (size === undefined) {
      if (url.href !== kernel.href || new Headers(init.headers).has('range')) throw new Error('Unexpected GNU engine asset');
      const response = await rawFetch(url, {...init, credentials: 'omit', redirect: 'error', signal});
      return verifyResponse(response, 200, 13346400);
    }
    if (url.search && (url.pathname !== asset('distro-15c80aff5089bf6cbcd82964bcecafa1bea5086aa526170bcbd4974b947cdf78.erofs').pathname || !/^\?kwb=\d{1,3}$/.test(url.search))) {
      throw new Error('Unexpected GNU image query');
    }
    const match = /^bytes=(\d{1,12})-(\d{1,12})$/.exec(new Headers(init.headers).get('range') || '');
    if (!match) throw new Error('GNU image requires bounded Range requests');
    const lo = Number(match[1]);
    const hi = Number(match[2]);
    const length = hi - lo + 1;
    if (lo < 0 || hi >= size || length <= 0 || length > RANGE_CAP || charged + length > DISK_READ_CAP || ++requests > 2048) {
      throw new Error('GNU image read budget exceeded');
    }
    charged += length;
    const response = verifyResponse(await rawFetch(url, {...init, credentials: 'omit', redirect: 'error', signal}), 206, length);
    const validator = response.headers.get('etag') || response.headers.get('last-modified');
    if (response.headers.get('content-range') !== `bytes ${lo}-${hi}/${size}` || !validator ||
        (validators.has(url.pathname) && validators.get(url.pathname) !== validator)) {
      discard(response);
      throw new Error('GNU image range or immutable validator mismatch');
    }
    validators.set(url.pathname, validator);
    return response;
  };
}

function discard(response) {
  if (response.body) response.body.cancel().catch(() => {});
}

function verifyResponse(response, status, length) {
  const encoding = response.headers.get('content-encoding');
  if (response.status !== status || response.headers.get('content-length') !== String(length) ||
      (encoding && encoding !== 'identity')) {
    discard(response);
    throw new Error('GNU asset response size or HTTP status mismatch');
  }
  return response;
}

async function getRunner(language, signal) {
  const {size, sha256} = runner[language];
  const response = verifyResponse(await rawFetch(asset('runners/' + language), {
    credentials: 'omit', redirect: 'error', signal,
  }), 200, size);
  const bytes = new Uint8Array(await response.arrayBuffer());
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  const actual = Array.from(digest, n => n.toString(16).padStart(2, '0')).join('');
  if (bytes.length !== size || actual !== sha256) throw new Error('GNU original runner hash mismatch');
  return bytes;
}

async function checkedShell(vm, script, args = [], input) {
  const result = await vm.exec('/bin/sh', ['-ceu', script, 'sh', ...args], {
    ...opt, encoding: 'buffer', maxBuffer: 4096, input,
  });
  if (result.exitCode !== 0 || result.signal !== null || result.stdout.length || result.stderr.length) {
    throw new Error('GNU guest setup or cleanup failed');
  }
}

async function collect(stream) {
  const output = new Uint8Array(STREAM_CAP);
  let length = 0;
  let truncated = false;
  for await (const chunk of stream) {
    const take = Math.min(chunk.byteLength, STREAM_CAP - length);
    output.set(chunk.subarray(0, take), length);
    length += take;
    if (take < chunk.byteLength) truncated = true;
  }
  return {bytes: output.subarray(0, length), truncated};
}

function emit(type, bytes) {
  if (bytes.length) send({type, bytes}, [bytes.buffer]);
}

async function run(data, request, signal) {
  const bytes = await getRunner(data.language, signal);
  const {createKernel} = await import(asset('sdk/dist/web.mjs').href);
  const vm = await createKernel({
    distro: asset('distro-15c80aff5089bf6cbcd82964bcecafa1bea5086aa526170bcbd4974b947cdf78.erofs').href,
    disks: [{kind: 'http', url: asset('root-2813d59c249a8745833c08fb94cb5029a6b60cc6e936e70aadde2ff27cd3d46d.ext4').href, readOnly: true, cacheTurns: false}],
    cpus: 1, memoryMiB: 768, worker: false,
  });
  try {
    if (vm.net || vm.stats().net || vm.stats().cpus !== 1) throw new Error('Unexpected GNU guest devices or CPU count');
    await checkedShell(vm, `
      test "$(ls /sys/class/net)" = lo
      test -z "$(awk 'NR>1 {print}' /proc/net/route)"
      test -z "$(awk '$0 ~ / - (9p|virtiofs) / {print}' /proc/self/mountinfo)"
      mkdir -m 755 ${root}
      mount -t ext4 -o ro,noload,nosuid,nodev /dev/wdb ${root}
      awk -v p=${root} '$5==p && $6 ~ /(^|,)ro(,|$)/ {ok=1} END {exit !ok}' /proc/self/mountinfo
      test "$(wc -l < ${root}/var/lib/ato-gnu-union-proof.tsv)" = 139
      mount -t tmpfs -o nosuid,nodev,size=24M,mode=755 tmpfs ${root}/ATO
      chown 1000:1000 ${root}/ATO
      install -d -m 700 -o 1000 -g 1000 ${root}/ATO/context
      mount -t tmpfs -o nosuid,nodev,size=24M,mode=1777 tmpfs ${root}/tmp
      mount --bind /dev/null ${root}/dev/null
      ln -s /usr/local/bin/ato-yargs ${root}/ATO/yargs
      ln -s /bin/bash ${root}/ATO/bash
      ln -s /ATO/default_runner ${root}/ATO/runner
      test ! -e ${root}/ATO/exe`);
    // Data goes through guest stdin to fixed files, never into shell syntax or outer paths.
    for (const [name, content] of [['code', data.code], ['default_runner', bytes],
      ['options', request.options], ['arguments', request.args], ['input', data.input]]) {
      await checkedShell(vm, 'umask 022; cat > "$1"; chmod 444 "$1"', [`${root}/ATO/${name}`], content);
    }
    const prefix = ['--userspec=1000:1000', '--groups=1000', root, '/usr/bin/env', '-i',
      'PATH=/usr/local/bin:/usr/bin:/bin', 'HOME=/ATO/context', 'LC_ALL=C', 'TMPDIR=/tmp'];
    const process = await vm.spawn('/usr/sbin/chroot', [...prefix, '/ATO/bash', '/ATO/runner'], {...opt, pty: false});
    const [exit, stdout, stderr] = await Promise.all([
      process.ended, collect(process.stdout), collect(process.stderr), process.stdin.getWriter().close(),
    ]);
    const code = exit.type === 'exit' ? exit.code : exit.type === 'signal' ? 128 + exit.signal : -1;
    if (!Number.isInteger(code) || code < 0 || code > 255) throw new Error('GNU guest process ended without an exit status');
    await checkedShell(vm, `umount ${root}/dev/null; umount ${root}/tmp; umount ${root}/ATO; umount ${root}`);
    return {code, stdout, stderr};
  } finally {
    await vm.stop();
    const lifecycle = await vm.exited;
    if (lifecycle.code !== 0) throw new Error('GNU guest failed to stop');
  }
}

self.onmessage = async ({data}) => {
  self.onmessage = null;
  const controller = new AbortController();
  try {
    const request = checkRequest(data);
    if (!self.crossOriginIsolated || typeof WebAssembly.Suspending !== 'function' || typeof WebAssembly.promising !== 'function') {
      throw new Error('GNU browser runtime requires cross-origin isolation and JSPI');
    }
    self.fetch = restrictedFetch(controller.signal);
    const result = await run(data, request, controller.signal);
    emit('stdout', result.stdout.bytes);
    emit('stderr', result.stderr.bytes);
    send({type: 'done', code: result.code, truncated: [result.stdout.truncated, result.stderr.truncated]});
  } catch (error) {
    send({type: 'error', message: (error instanceof Error ? error.message : 'GNU browser runtime failed').slice(0, 512)});
  } finally {
    controller.abort();
    self.close();
  }
};
