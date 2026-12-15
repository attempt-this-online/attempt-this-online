// Exercise the real transport without waiting a minute or running a compiler.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import * as chapel from '../wasm/chapel-private/host.mjs';

const source = await readFile(new URL('../lib/api.ts', import.meta.url), 'utf8');
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
});
let now = 0;
const workers = [];
class Worker {
  constructor() { workers.push(this); }
  postMessage() {}
  terminate() { this.closed = true; }
  send(data) { this.onmessage({ data }); }
}
const api = {};
const location = new URL('https://test.invalid/');
const registry = {
  example: { worker: 'example', options: false },
  chapel: { worker: 'chapel-private', options: false, requiresIsolation: true },
};
runInNewContext(outputText, {
  exports: api, process: { env: {} }, Worker, TextEncoder, URL, location, crossOriginIsolated: true,
  performance: { now: () => now }, setTimeout, clearTimeout,
  require(name) {
    if (name === '../wasm/chapel-private/host.mjs') return chapel;
    assert.equal(name, './wasm-runtimes.generated.json');
    return { default: registry };
  },
});
const request = { language: 'example', options: [], programArguments: [], timeout: 60 };
const [stop, result] = api.runLocal(request);
now = 60000;
workers[0].send({ type: 'done', code: 0 });
stop();
const [{ Done: late }, next] = await result;
assert.equal(late.timed_out, true);
assert.equal(late.status_type, 'stopped');
assert.equal(next, null);
assert.ok(workers[0].closed);
const [cancel, stopped] = api.runLocal(request);
cancel();
workers[1].send({ type: 'done', code: 0 });
assert.equal((await stopped)[0].Done.status_type, 'stopped');
assert.ok(workers[1].closed);
const [, fresh] = api.runLocal(request);
workers[2].send({ type: 'done', code: 7 });
const [{ Done: recovered }] = await fresh;
assert.equal(recovered.timed_out, false);
assert.equal(recovered.status_value, 7);
assert.ok(workers[2].closed);
console.log('ok runLocal delayed deadline, Stop, late message, fresh worker');

// Use real MessageChannels and the same host as the editor; no threads run.
Object.assign(globalThis, {
  Worker, location, crossOriginIsolated: true, performance: { now: () => now }, window: new EventTarget(),
});
const ch = { ...request, language: 'chapel', code: Uint8Array.of(42), input: new Uint8Array() };
registry.chapel.options = true;
assert.throws(() => api.runLocal(ch), /registration/);
registry.chapel.options = false;
const [dispose, first] = api.runLocal(ch);
const bytes = Uint8Array.of(0, 255);
const owner = workers.at(-1);
owner.send({ type: 'stdout', bytes });
owner.send({ type: 'stderr', bytes });
owner.send({ type: 'done', code: 9, truncated: [true, false] });
dispose();
const [{ Stdout }, second] = await first;
const [{ Stderr }, third] = await second;
const [{ Done }, end] = await third;
assert.deepEqual(Stdout, bytes);
assert.deepEqual(Stderr, bytes);
assert.equal(Done.status_value, 9);
assert.equal(Done.stdout_truncated, true);
assert.equal(Done.stderr_truncated, false);
assert.equal(end, null);
assert.ok(owner.closed);
const [interrupt, interrupted] = api.runLocal(ch);
const stale = workers.at(-1).onmessage;
interrupt();
assert.equal((await interrupted)[0].Done.status_type, 'stopped');
assert.throws(() => api.runLocal(ch, true));
now += 3500;
assert.throws(() => api.runLocal(ch));
const [, retry] = api.runLocal(ch, true);
stale({ data: { type: 'stdout', bytes } });
now += 60000;
workers.at(-1).send({ type: 'done', code: 0, truncated: [false, false] });
assert.equal((await retry)[0].Done.timed_out, true);
assert.ok(api.chapelAdmission().blocked);
const [, ordinary] = api.runLocal(request);
workers.at(-1).send({ type: 'done', code: 0 });
assert.equal((await ordinary)[0].Done.status_value, 0);
console.log('ok private Chapel registration, raw streams, flags, Stop/timeout, stale generation and ordinary isolation');
