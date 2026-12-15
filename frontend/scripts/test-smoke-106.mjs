import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { constants, runInNewContext } from 'node:vm';
import { runChapelSmoke } from './smoke-chapel.mjs';
import { check106, exact106, usesChapel, verify106 } from './smoke-target.mjs';

const read = async path => JSON.parse(await readFile(new URL(path, import.meta.url), 'utf8'));
const [catalog, registry] = await Promise.all([read('../../languages.json'), read('smoke-106.json')]);
const ids = Object.keys(catalog);
const env = { ATO_TEST_EXPECT_106: '1' };
assert.equal(exact106(env, []), true);
assert.equal(exact106({ ATO_TEST_EXPECT_104: '1' }, []), false);
assert.throws(() => exact106(env, ['chapel']));
for (const override of [
  { ATO_TEST_EXPECT_104: '1' }, { ATO_TEST_EXPECT_106: 'true' }, { ATO_TEST_REGISTRY: 'other' },
  { ATO_TEST_REGISTRY: '' }, { ATO_TEST_FIXTURE_TIMEOUT: '60000' }, { ATO_TEST_FIXTURE_TIMEOUT: '1' },
]) assert.throws(() => exact106({ ...env, ...override }, []));
check106(catalog, registry);
verify106(ids, 1, 1);
for (const mutate of [
  r => { delete r.chapel; }, r => { r.extra = r.chapel; },
  r => { r.extra = r.chapel; delete r.chapel; }, r => { r.chapel = r.python; },
  r => { r.kotliN = r.kotlin; delete r.kotlin; }, r => { r.kotlin.worker = 'kotlin'; },
  r => { r.dyalog_apl.requiresIsolation = false; }, r => { r.elm.options = false; },
  r => { r.chapel.options = true; }, r => { delete r.julia.requiresIsolation; },
  r => { r.raku.worker = 'ruby'; }, r => { r.python.recipe.entry = {}; },
]) {
  const r = structuredClone(registry);
  mutate(r);
  assert.throws(() => check106(catalog, r));
}
assert.throws(() => check106({ ...catalog, extra: {} }, registry));
for (const [elm, raku] of [[0, 1], [1, 0], [1, 2], [2, 1]]) assert.throws(() => verify106(ids, elm, raku));
assert.throws(() => verify106([...ids.slice(1), ids[1]], 1, 1));
assert.throws(() => usesChapel('chapel', registry.python));
assert.throws(() => usesChapel('python', registry.chapel));
for (const id of ids) assert.equal(usesChapel(id, registry[id]), id === 'chapel');
console.log('ok exact 106 selection, profiles, one result per ID, mandatory Elm and Raku proofs');

// Exercise the exact serialized Playwright callback. Resolve only the expected
// staged import to the identical source file, without a bundler or real Worker.
const base = 'https://test.invalid/prefix/';
const fixture = catalog.chapel.hello_world;
const params = { language: 'chapel', base, fixtureTimeout: 60000, fixture };
let now = 100, timer, importCount = 0, ready;
const workers = [];
const host = new URL('../wasm/chapel-private/host.mjs', import.meta.url);
const clock = { now: () => now };
Object.assign(globalThis, {
  location: new URL(base), crossOriginIsolated: true, window: new EventTarget(), performance: clock,
  Worker: class {
    constructor(url) {
      assert.equal(url.href, `${base}wasm/chapel-private.js`);
      this.closed = 0;
      workers.push(this);
      ready();
    }
    postMessage(data, ports) {
      assert.equal(ports.length, 1);
      assert.deepEqual([...data.code], [...new TextEncoder().encode(fixture.code)]);
      assert.equal(data.language, 'chapel');
    }
    terminate() { ++this.closed; }
    send(data) { this.onmessage({ data }); }
  },
});
const run = runInNewContext(`(${runChapelSmoke})`, {
  TextEncoder, performance: clock,
  URL: class {
    constructor(path, site) {
      assert.equal(site, base);
      assert.equal(path, 'wasm/assets/chapel-private/host.mjs');
      // Isolated module state for each independent simulated page.
      this.href = `${host.href}?test=${++importCount}`;
    }
  },
  setTimeout(fn, delay) { assert.equal(delay, 60000); timer = fn; return 1; },
  clearTimeout() { timer = undefined; },
}, { importModuleDynamically: constants.USE_MAIN_CONTEXT_DEFAULT_LOADER });
for (const invalid of [{ language: 'other' }, { fixtureTimeout: 60001 }, { fixtureTimeout: 0 }]) {
  await assert.rejects(run({ ...params, ...invalid }), /Invalid Chapel/);
}
assert.equal(importCount, 0);
const slowImport = run(params);
now += 60000; // import continuation beats delayed timer
await assert.rejects(slowImport, /timed out/);
const stuck = run(params);
timer();
await assert.rejects(stuck, /timed out/);
assert.equal(workers.length, 0);
const done = { type: 'done', code: 0, truncated: [false, false], phase: 'program' };
for (const mode of ['success', 'late', 'timer', 'stderr', 'wrong phase', 'fault']) {
  const start = now;
  const count = workers.length;
  const started = new Promise(resolve => { ready = resolve; });
  const result = run(params);
  now += 900; // import time cannot become extra execution time
  await Promise.race([started, result.then(() => assert.fail('Unexpected early result'))]);
  assert.equal(workers.length, count + 1);
  const owner = workers.at(-1);
  const stale = owner.onmessage;
  if (mode === 'success') {
    const bytes = new TextEncoder().encode(fixture.output);
    for (const byte of bytes) owner.send({ type: 'stdout', bytes: Uint8Array.of(byte) });
    owner.send(done);
    const response = await result;
    assert.deepEqual([...response.stdout], [...bytes]);
    assert.equal(response.stderr, '');
    assert.equal(response.code, 0);
    assert.deepEqual(response.truncated, [false, false]);
  } else {
    const reason = {
      late: /timed out/, timer: /timed out/, stderr: /stderr bytes/,
      'wrong phase': /program terminal/, fault: /relay failed/,
    }[mode];
    if (mode === 'late') { now = start + 60000; owner.send(done); }
    if (mode === 'timer') timer();
    if (mode === 'stderr') owner.send({ type: 'stderr', bytes: Uint8Array.of(239, 187, 191) });
    if (mode === 'wrong phase') owner.send({ ...done, phase: 'lld' });
    if (mode === 'fault') owner.onerror({});
    await assert.rejects(result, reason);
  }
  stale({ data: done });
  assert.equal(owner.closed, 1);
  assert.equal(timer, undefined);
}
assert.equal(workers.length, 6);
console.log('ok shared Chapel host, import budget, original absolute deadline, disposal, raw stderr, program terminal');
