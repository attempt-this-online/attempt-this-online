/* Scala.js experimental backend for scala3. One disposable Worker per request. */
'use strict';

const cap = 128 * 1024;
const maxCode = 128 * 1024;
const maxInput = 128 * 1024;
const maxArgBytes = 32 * 1024;
const maxLinkedBytes = 8 * 1024 * 1024;
const root = new URL('./assets/scala3-js/', self.location.href);
const asset = path => new URL(path, root).href;
const utf8 = new TextDecoder('utf-8', { fatal: true });
const encoder = new TextEncoder();
const send = self.postMessage.bind(self);

function checkRequest(data) {
  if (data?.language !== 'scala3' || !(data.code instanceof Uint8Array) || !(data.input instanceof Uint8Array)) {
    throw new Error('Invalid Scala.js request');
  }
  if (data.code.length > maxCode || data.input.length > maxInput) throw new Error('Scala.js source or stdin exceeds 128 KiB');
  if (!Array.isArray(data.options) || data.options.length) throw new Error('Compiler options are not supported');
  const args = data.programArguments;
  if (!Array.isArray(args) || args.length > 256) throw new Error('Scala.js accepts at most 256 program arguments');
  let bytes = 0;
  for (const arg of args) {
    if (typeof arg !== 'string' || arg.length > maxArgBytes || arg.includes('\0')) throw new Error('Invalid Scala.js argument');
    bytes += encoder.encode(arg).length;
    if (bytes > maxArgBytes) throw new Error('Scala.js arguments exceed 32 KiB');
  }
}

async function get(url) {
  const parsed = new URL(url);
  if (parsed.origin !== root.origin || !parsed.pathname.startsWith(root.pathname)) throw new Error('Unexpected Scala.js asset path');
  const response = await fetch(url, { redirect: 'error' });
  if (!response.ok) throw new Error(`Missing Scala.js asset: ${parsed.pathname}`);
  return response;
}

function emit(type, bytes) {
  if (bytes.length) send({ type, bytes }, [bytes.buffer]);
}

function compileFailure(compilation) {
  const rendered = compilation.output || 'Scala.js compilation failed';
  const buffer = new Uint8Array(cap);
  const { read, written } = encoder.encodeInto(rendered, buffer);
  const hasNewline = written > 0 && buffer[written - 1] === 10;
  const addNewline = read === rendered.length && !hasNewline;
  if (addNewline && written < cap) buffer[written] = 10;
  emit('stderr', buffer.slice(0, written + Number(addNewline && written < cap)));
  send({ type: 'done', code: 1, truncated: [false, read < rendered.length || (addNewline && written === cap)] });
}

function validSnapshot(result) {
  return result.stdout instanceof Uint8Array && result.stdout.length <= cap &&
    result.stderr instanceof Uint8Array && result.stderr.length <= cap &&
    Array.isArray(result.truncated) && result.truncated.length === 2 &&
    result.truncated.every(value => typeof value === 'boolean');
}

self.onmessage = async ({ data }) => {
  self.onmessage = null;
  let phase = 'input';
  try {
    checkRequest(data);
    const source = utf8.decode(data.code);
    phase = 'startup';
    const [{ ScalaToolchain, selectEntryPoint }, { readZipEntries }, { createLinkedModuleURL }, bridge, helperResponse] =
      await Promise.all([
        import(asset('toolchain/host/toolchain.js')), import(asset('toolchain/host/zip.js')),
        import(asset('toolchain/host/module-loader.js')), import(asset('bridge.mjs')), get(asset('helper-ir.json')),
      ]);
    const tools = await ScalaToolchain.load({ manifestUrl: asset('toolchain/manifest.json') });
    if (tools.supportsMacros) throw new Error('Unexpected macro-enabled Scala.js toolchain');
    const helper = (await helperResponse.json()).map(entry => ({
      path: entry.path, bytes: Uint8Array.from(atob(entry.b64), char => char.charCodeAt(0)),
    }));
    phase = 'compile';
    const compilation = await tools.compile({ 'Main.scala': source });
    if (!compilation.ok) { compileFailure(compilation); return; }
    phase = 'link';
    const entry = selectEntryPoint(compilation.entryPoints);
    if (!entry.ok) throw new Error(entry.error);
    const runtime = new Uint8Array(await (await get(tools.runtimeIRUrl)).arrayBuffer());
    const ir = (await readZipEntries(runtime, name => name.endsWith('.sjsir')))
      .map(item => ({ path: '/runtime/' + item.name, bytes: item.bytes }));
    const linked = await bridge.linkAtoMain([...ir, ...helper], compilation.irFiles, entry.mainClass, data.programArguments);
    if (!(linked.code instanceof Uint8Array) || linked.code.length > maxLinkedBytes) throw new Error('Scala.js linked module exceeds 8 MiB');
    phase = 'run';
    self.__atoStdin = data.input;
    const { url, revoke } = createLinkedModuleURL({ target: 'js', code: utf8.decode(linked.code) });
    try {
      const mod = await import(url);
      await Promise.resolve();
      const snapshot = mod.atoSnapshot();
      if (!validSnapshot(snapshot)) throw new Error('Invalid Scala.js output snapshot');
      emit('stdout', Uint8Array.from(snapshot.stdout));
      emit('stderr', Uint8Array.from(snapshot.stderr));
      // ATO adapter completion only; Scala.js does not implement JVM System.exit.
      send({ type: 'done', code: 0, truncated: snapshot.truncated });
    } finally { revoke(); delete self.__atoStdin; }
  } catch (error) {
    const message = (error?.message || String(error)).split('data:text/javascript')[0].slice(0, 2048);
    send({ type: 'error', message: `Scala.js ${phase}: ${message}` });
  }
};
