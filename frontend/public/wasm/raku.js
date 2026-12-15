// Rakudo 2026.11 / MoarVM 2026.11. Only staged by the experimental local profile.
'use strict';

const assetRoot = new URL('./assets/raku/', self.location.href);
const limit = 128 * 1024;
const encoder = new TextEncoder();
const program = '/ATO/code';
const boot = ['--execname=/rakudo/bin/raku', '--libpath=/rakudo/runtime', '--libpath=/nqp/lib',
  '/rakudo/runtime/rakudo.moarvm'];
const memberPath = /^(?:nqp\/lib|rakudo\/runtime(?:\/(?:Perl6(?:\/BOOTSTRAP)?|Raku))?)\/[A-Za-z0-9.]+\.moarvm$/;

async function get(name) {
  const url = new URL(name, assetRoot);
  if (url.origin !== self.location.origin || !url.href.startsWith(assetRoot.href)) {
    throw new Error('Invalid Raku asset location');
  }
  const response = await fetch(url, { mode: 'same-origin', credentials: 'same-origin', redirect: 'error' });
  if (!response.ok) throw new Error(`Could not load Raku asset ${name} (${response.status})`);
  return response;
}

self.onmessage = async ({ data }) => {
  self.onmessage = null;
  const truncated = [false, false];
  function stream(index) {
    const type = index ? 'stderr' : 'stdout';
    const pending = new Uint8Array(4096);
    let used = 0, size = 0, nextLineFlush = 0;
    function flush() {
      if (!size) return;
      const bytes = pending.slice(0, size);
      size = 0;
      self.postMessage({ type, bytes }, [bytes.buffer]);
    }
    function write(byte) {
      if (byte == null) { flush(); return; }
      if (used === limit) { truncated[index] = true; return; }
      used++;
      pending[size++] = byte;
      if (size === pending.length || (byte === 10 && performance.now() >= nextLineFlush)) {
        nextLineFlush = performance.now() + 16;
        flush();
      }
    }
    return { write, flush };
  }
  const out = stream(0), err = stream(1);
  try {
    const { language, code, input, options, programArguments } = data;
    if (language !== 'raku') throw new Error('Unsupported Raku worker language');
    if ([...options, ...programArguments].some(arg => arg.includes('\0'))) {
      throw new Error('Raku arguments cannot contain NUL');
    }
    const names = (await (await get('members.txt')).text()).trim().split('\n');
    if (names.length !== 29 || new Set(names).size !== names.length || names.some(name => !memberPath.test(name))) {
      throw new Error('Invalid Raku bytecode manifest');
    }
    const [glue, wasmBinary, members] = await Promise.all([
      get('moar.js').then(response => response.blob()),
      get('moar.wasm').then(response => response.arrayBuffer()),
      Promise.all(names.map(async name => [name, new Uint8Array(await (await get(`runtime/${name}`)).arrayBuffer())])),
    ]);
    // Fetch the trusted glue ourselves so redirects are prohibited for scripts too.
    const glueUrl = URL.createObjectURL(new Blob([glue], { type: 'text/javascript' }));
    try { importScripts(glueUrl); }
    finally { URL.revokeObjectURL(glueUrl); }

    let offset = 0;
    const mod = await createMoar({
      wasmBinary,
      preRun: [m => {
        m.ENV.MVM_SPESH_DISABLE = '1';
        m.ENV.RAKUDO_HOME = '/rakudo';
        m.ENV.NQP_HOME = '/nqp';
        m.ENV.HOME = '/ATO';
        const fs = m.FS;
        for (const dir of ['/nqp', '/nqp/lib', '/rakudo', '/rakudo/runtime', '/rakudo/runtime/Perl6',
                           '/rakudo/runtime/Perl6/BOOTSTRAP', '/rakudo/runtime/Raku', '/rakudo/core',
                           '/rakudo/site', '/rakudo/vendor', '/ATO', '/ATO/context']) fs.mkdir(dir);
        for (const [file, bytes] of members) fs.writeFile(`/${file}`, bytes, { canOwn: true });
        fs.init(() => offset < input.length ? input[offset++] : null, out.write, err.write);
        fs.writeFile(program, code);
        fs.writeFile('/ATO/input', input);
        fs.chmod('/ATO/input', 0o444);
        fs.chdir('/ATO/context');
      }],
    });
    self.WebSocket = undefined;
    self.XMLHttpRequest = undefined;
    self.fetch = undefined;
    self.importScripts = undefined;
    const status = mod.callMain([...boot, ...options, program, ...programArguments]);
    if (!Number.isInteger(status)) throw new Error('No exit status from MoarVM');
    out.flush(); err.flush();
    self.postMessage({ type: 'done', code: status, truncated });
  } catch (error) {
    const message = error?.message || String(error);
    for (const byte of encoder.encode(`[Raku] ${message}\n`)) err.write(byte);
    out.flush(); err.flush();
    self.postMessage({ type: 'done', code: 1, truncated });
  } finally { self.close(); }
};
