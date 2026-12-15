import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import { runSmokeWorker } from './smoke-worker.mjs';
import { elmGate, isPinnedBlob, isPreviewRequest, isRakuGlue } from './smoke-requests.mjs';

const base = new URL('http://127.0.0.1:42741/ato/');
const uuid = '2d00b44e-830e-49c0-b726-ab63d434a332';
const blob = `blob:${base.origin}/${uuid}`;
assert.ok(isPreviewRequest(new URL('wasm/raku.js', base), base));
assert.ok(isPreviewRequest(new URL('https://example.org/ato/'), new URL('https://example.org/')));
for (const path of ['/ato/api/run', '/outside', '/ato2/test', 'https://example.org/ato/', 'file:///ato/',
  'data:text/plain,test', blob, `blob:https://example.org/${uuid}`]) {
  assert.equal(isPreviewRequest(new URL(path, base), base), false, path);
}

const body = Buffer.from('local test glue');
const pin = createHash('sha256').update(body).digest('hex');
const check = ({ url = blob, method = 'GET', type = 'other', status = 200,
  mime = 'text/javascript', bytes = body, missing = false } = {}) => isRakuGlue({
  url: () => url, method: () => method, resourceType: () => type,
  response: async () => missing ? null : {
    status: () => status, headers: () => ({ 'content-type': mime }), body: async () => bytes,
  },
}, base, pin);
assert.ok(await check());
for (const url of [`blob:https://example.org/${uuid}`, `blob:null/${uuid}`, `blob:${base.origin}/ato/${uuid}`,
  `${blob}?query`, `${blob}/other`, `data:text/javascript,test`, `${base.origin}/${uuid}`]) {
  assert.equal(await check({ url }), false, url);
}
for (const change of [{ method: 'POST' }, { type: 'script' }, { status: 404 }, { mime: 'text/plain' },
  { bytes: Buffer.from('wrong') }, { missing: true }]) assert.equal(await check(change), false);
console.log('ok preview request scope and pinned local Raku bootstrap');

const fixture = JSON.parse(await readFile(new URL('../../languages.json', import.meta.url))).elm.hello_world;
const source = await readFile(new URL('../public/wasm/elm-cli.js', import.meta.url));
const worker = 'elm-cli';
const active = [{ url: () => new URL('wasm/elm-cli.js', base).href }];
const main = { isDetached: () => false };
const page = (workers = active, frame = main) => ({ workers: () => workers, mainFrame: () => frame });
const makeGate = (override = {}) => elmGate({ base, fixture, worker, source, page: page(), ...override });
for (const change of [{ worker: 'raku' }, { source: Buffer.from('changed') }, { fixture: { ...fixture, input: 'changed' } }]) {
  assert.throws(() => makeGate(change), /Elm/);
}
function request({ frame = () => main, bytes = body, length = String(body.length), redirect = null, encoding,
  url = blob, responseURL = blob, type = 'other', method = 'GET', mime = 'text/javascript',
  status = 200, missing = false, unreadable = false } = {}) {
  return {
    url: () => url, method: () => method, resourceType: () => type,
    frame, redirectedFrom: () => redirect, redirectedTo: () => null,
    response: async () => missing ? null : {
      url: () => responseURL, status: () => status,
      headers: () => ({ 'content-type': mime, 'content-length': length, 'content-encoding': encoding }),
      body: async () => { if (unreadable) throw Error('unreadable'); return bytes; },
    },
  };
}
const strict = change => isPinnedBlob(request(change), base, pin, body.length);
assert.ok(await strict());
for (const change of [{ url: `blob:null/${uuid}` }, { url: blob + '/other' }, { url: blob + '?' },
  { responseURL: blob + '/other' }, { redirect: {} }, { type: 'script' }, { method: 'POST' },
  { status: 201 }, { mime: 'text/plain' }, { missing: true }, { unreadable: true }, { encoding: 'gzip' },
  { length: null }, { length: '10000000' }, { bytes: Buffer.alloc(body.length) }, { bytes: Buffer.alloc(0) },
  { bytes: Buffer.alloc(body.length + 1) }]) assert.equal(await strict(change), false);
assert.equal(await makeGate().verify(), false, 'missing import');
for (const workers of [[], [...active, ...active], [{ url: () => new URL('wasm/raku.js', base).href }]]) {
  assert.equal(makeGate({ page: page(workers) }).observe(request()), false);
}
const unrelated = { isDetached: () => false };
for (const frame of [() => unrelated, () => null, () => { throw Error('no frame'); }]) {
  const scoped = makeGate();
  assert.equal(scoped.observe(request({ frame })), false, 'unrelated or unavailable frame must escape');
  assert.ok(scoped.observe(request()), 'unrelated import must not consume the real page slot');
  assert.equal(await scoped.verify(), false);
}
const detached = { isDetached: () => true };
assert.equal(makeGate({ page: page(active, detached) }).observe(request({ frame: () => detached })), false);
for (const absent of [{}, { ...request(), frame: undefined }]) {
  assert.equal(makeGate().observe(absent), false, 'missing frame API');
}
const gate = makeGate();
assert.ok(gate.observe(request()));
assert.equal(gate.observe(request()), false, 'duplicate must escape');
assert.equal(await gate.verify(), false, 'Raku/test bytes cannot satisfy Elm');
assert.equal(gate.observe(request()), false, 'late import');
console.log('ok Elm fixture pins and strict single import checks');

// Exercise the exact function serialized by page.evaluate with a deterministic clock.
function dispatch(language = 'elm', binding = true) {
  let now = 0, timer, terminated = 0, instance, verify;
  const checked = new Promise(resolve => { verify = resolve; });
  const run = runInNewContext(`(${runSmokeWorker})`, {
    URL, TextEncoder, TextDecoder, performance: { now: () => now },
    setTimeout(fn, delay) { assert.equal(delay, 60000); timer = fn; return 1; },
    clearTimeout() { timer = undefined; }, verifyElmImport: binding ? () => checked : undefined,
    Worker: class {
      constructor() { instance = this; }
      postMessage(data) { assert.equal(data.timeout, 60); }
      terminate() { terminated++; }
    },
  });
  const result = run({ language, runtime: { worker }, fixture, base: base.href, fixtureTimeout: 60000 });
  const send = type => instance.onmessage({ data: { type, code: 0, truncated: [false, false] } });
  send('done');
  return { result, send, verify, expire: () => timer(), advance: () => { now = 60000; },
    stopped: () => terminated === 1 && timer === undefined };
}
const early = dispatch();
assert.equal(early.stopped(), false);
early.verify(true);
assert.equal((await early.result).code, 0);
assert.ok(early.stopped());
for (const attempt of [x => x.expire(), x => { x.advance(); x.verify(true); },
  x => x.verify(false), x => x.send('done'), x => x.send('stdout')]) {
  const x = dispatch();
  attempt(x);
  await assert.rejects(x.result, /timed out|Elm import|after done/);
  x.verify(true);
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(x.stopped());
}
const missing = dispatch('elm', false);
await assert.rejects(missing.result, /Elm import/);
assert.ok(missing.stopped());
const other = dispatch('brainfuck');
assert.ok(other.stopped());
assert.equal((await other.result).code, 0);
console.log('ok bounded Elm verification before teardown, ordinary worker unchanged');
