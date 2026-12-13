// Source-only, deterministic ownership and protocol tests. No compiler or
// program runs here; the eight Wasm bytes below are an empty module header.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';

let now = 100;
const base = 'https://test.invalid/prefix/';
const ownerURL = `${base}wasm/chapel-private.js`;
const glue = `${base}wasm/assets/chapel-private/runtime-glue.js`;
const timers = new Map();
const listeners = new Set();
const workers = [];
let port, failAt;
class Worker {
  constructor(url, options) {
    if (workers.length === failAt) throw Error('partial spawn');
    this.url = String(url);
    this.name = options?.name;
    this.sent = [];
    this.closed = 0;
    workers.push(this);
  }
  postMessage(...args) { this.sent.push(args); }
  terminate() { ++this.closed; }
  send(data) { this.onmessage({ data }); }
}
class MessageChannel {
  constructor() {
    port = this.port1 = new WorkerPort();
    this.port2 = port.peer = new WorkerPort();
  }
}
class WorkerPort {
  sent = [];
  postMessage(value) { this.sent.push(value); }
  close() { this.closed = true; }
  send(data) { this.onmessage({ data }); }
}
Object.assign(globalThis, {
  MessageChannel, Worker, crossOriginIsolated: true, location: new URL(base),
  performance: { now: () => now },
  setTimeout(fn, ms) { timers.set(fn, ms); return fn; },
  clearTimeout(fn) { timers.delete(fn); },
  window: {
    addEventListener(type, fn) { assert.equal(type, 'pagehide'); listeners.add(fn); },
    removeEventListener(type, fn) { assert.equal(type, 'pagehide'); listeners.delete(fn); },
  },
});
const request = {
  language: 'chapel', code: Uint8Array.of(42), input: Uint8Array.of(0, 255),
  options: [], programArguments: ['a b'],
};
const load = {
  cmd: 'load', handlers: ['onExit', 'onAbort', 'printErr'], workerID: 1,
  wasmModule: new WebAssembly.Module(Uint8Array.of(0, 97, 115, 109, 1, 0, 0, 0)),
  wasmMemory: new WebAssembly.Memory({ shared: true, initial: 1024, maximum: 1024 }),
};
const run = { cmd: 'run', start_routine: 42, pthread_ptr: 144, arg: 0 };
const done = { type: 'done', code: 7, truncated: [false, true] };
const create = id => port.send({ kind: 'create', id });
const send = (data, id = 1) => port.send({ kind: 'send', id, data });
const retire = id => port.send({ kind: 'retire', id });
let scenario = 0;
async function fresh() {
  workers.length = 0;
  failAt = undefined;
  const { startChapel, chapelAdmission } = await import(`../wasm/chapel-private/host.mjs?${++scenario}`);
  const events = [];
  const start = params => startChapel({
    request, base, deadline: now + 60000,
    onMessage: x => events.push(x), onError: () => events.push('error'),
    onTimeout: () => events.push('timeout'), onStop: () => events.push('stop'), ...params,
  });
  return { start, events, chapelAdmission };
}
function clean() {
  assert.ok(workers.every(w => w.closed === 1 && !w.onmessage && !w.onerror && !w.onmessageerror));
  assert.ok(port.closed && port.peer.closed && !port.onmessage && !port.onmessageerror);
  assert.equal(listeners.size, 0);
  assert.equal(timers.size, 0);
}
{
  const { start, events, chapelAdmission } = await fresh();
  assert.throws(() => start({ onStop: undefined }));
  assert.throws(() => start({ base: 'https://other.invalid/' }));
  for (const bad of [{ language: 'other' }, { code: Uint8Array.of(0) }, { options: ['--foo'] },
    { programArguments: ['x\0'] }, { input: new Uint8Array(1024 * 1024 + 1) }]) {
    assert.throws(() => start({ request: { ...request, ...bad } }));
  }
  globalThis.crossOriginIsolated = false;
  assert.throws(() => start());
  globalThis.crossOriginIsolated = true;
  assert.equal(workers.length, 0);
  const stop = start();
  assert.throws(() => start());
  assert.equal(workers[0].url, ownerURL);
  assert.deepEqual(workers[0].sent, [[request, [port.peer]]]);
  for (let id = 1; id <= 5; id++) {
    create(id);
    assert.equal(workers[id].url, glue);
    assert.equal(workers[id].name, `em-pthread-${id}`);
    send({ ...load, workerID: id }, id);
  }
  send(run);
  workers[1].send({ cmd: 'loaded' });
  const mailbox = { cmd: 'checkMailbox', targetThread: 144 };
  const cleanup = { cmd: 'cleanupThread', thread: 144 };
  const handler = { cmd: 'callHandler', handler: 'printErr', args: ['diagnostic'] };
  for (const msg of [mailbox, cleanup, handler]) workers[1].send(msg);
  assert.deepEqual(port.sent, [{ cmd: 'loaded' }, mailbox, cleanup, handler].map(data => ({ id: 1, data })));
  send(run); // logical reuse, not a new concrete Worker
  send(mailbox);
  assert.deepEqual(workers[1].sent, [[load], [run], [run], [mailbox]]);
  retire(2);
  const stdout = { type: 'stdout', bytes: Uint8Array.of(0, 255) };
  const delayed = workers[0].onmessage;
  const spawn = port.onmessage;
  workers[0].send(stdout);
  stop(); stop(); clean();
  assert.deepEqual(events, [stdout, 'stop']);
  now += 3499;
  assert.throws(() => start({ retry: true }));
  now++;
  assert.throws(() => start());
  start({ retry: true });
  spawn({ data: { kind: 'create', id: 6 } }); delayed({ data: stdout }); stop();
  assert.equal(workers.length, 7);
  assert.equal(workers.at(-1).closed, 0);
  workers.at(-1).send(done);
  assert.deepEqual(events, [stdout, 'stop', done]);
  assert.equal(chapelAdmission().retry, false);
  clean();
}
{
  const { start, events, chapelAdmission } = await fresh();
  start(); create(1);
  [...listeners][0](); clean();
  now += 3500;
  start({ retry: true });
  now += 60000;
  create(1); // queued creation cannot beat the absolute deadline
  clean();
  now += 3500;
  assert.equal(chapelAdmission().blocked, true);
  assert.throws(() => start({ retry: true }));
  assert.deepEqual(events, ['stop', 'timeout']);
}
{
  const { start, events, chapelAdmission } = await fresh();
  const stop = start(); create(1); create(2);
  workers[1].terminate = () => { throw Error('mock termination error'); };
  stop(); stop();
  assert.equal(workers[0].closed, 1);
  assert.equal(workers[2].closed, 1);
  assert.equal(chapelAdmission().blocked, true);
  assert.deepEqual(events, ['error']);
}
{
  const { start, events } = await fresh();
  start({ deadline: now + 90000 });
  const [[alarm, ms]] = timers;
  assert.equal(ms, 60000);
  now += ms; alarm(); clean();
  assert.deepEqual(events, ['timeout']);
}
for (const reject of [
  () => create(1), () => create(3), () => send(run),
  () => { retire(1); create(1); }, () => { retire(1); send(load); },
  () => port.send({ kind: 'create', id: 2, url: 'https://other.invalid' }),
  () => port.send({ kind: 'unknown', id: 1 }),
  () => send({ ...load, handlers: ['constructor'] }),
  () => send({ ...load, wasmMemory: {} }),
  () => send({ ...load, transferList: [] }),
  () => { send(load); send(load); },
  () => { send(load); send({ cmd: 'spawnThread' }); },
  () => { send(load); workers[1].send({ cmd: 'loaded' }); workers[1].send({ cmd: 'callHandler', handler: 'print', args: [] }); },
  () => { send(load); workers[1].send({ cmd: 'loaded', targetThread: 1 }); },
  () => { workers[1].postMessage = () => { throw Error('clone'); }; send(load); },
  () => { for (let i = 2; i <= 25; ++i) create(i); },
  () => { failAt = 2; create(2); },
  () => workers[0].send({ type: 'stdout', bytes: new Uint8Array(131073) }),
  () => workers[0].send({ type: 'stdout', bytes: new Uint8Array(4).subarray(1) }),
  () => workers[0].send({ type: 'done', code: 0 }),
  () => workers[1].onerror({}), () => workers[0].onmessageerror({}),
  () => port.onmessageerror({}), () => port.onmessage({ ports: [{}] }),
]) {
  const { start, events } = await fresh();
  const stop = start(); create(1); reject(); stop(); clean();
  assert.deepEqual(events, ['error'], String(reject));
}
console.log('ok Chapel admission, dynamic pool, protocol boundaries, deadline, Stop, pagehide and restart');

const boot = await readFile(new URL('../public/wasm/chapel-private.js', import.meta.url), 'utf8');
function bootstrap() {
  const imports = [];
  const self = { location: new URL(ownerURL) };
  runInNewContext(boot, { self, URL, importScripts(path) {
    imports.push(path);
    self.onmessage = ({ data }) => assert.equal(data, request);
  } });
  return { self, imports };
}
const inert = bootstrap();
assert.throws(() => inert.self.onmessage({ data: request, ports: [] }));
assert.deepEqual(inert.imports, []);
const { self, imports } = bootstrap();
const broker = new WorkerPort();
self.onmessage({ data: request, ports: [broker] });
assert.deepEqual(imports, ['assets/chapel-private/local-worker.js']);
const options = { name: 'em-pthread-1', workerData: 'em-pthread' };
assert.throws(() => new self.Worker('https://other.invalid/', options));
assert.throws(() => new self.Worker(glue, { ...options, type: 'module' }));
assert.throws(() => new self.Worker(glue, { name: 'other' }));
const thread = new self.Worker(glue, options);
assert.throws(() => thread.postMessage(run, [{}]));
thread.postMessage(run, []);
thread.terminate();
assert.deepEqual(broker.sent.map(x => x.kind), ['create', 'send', 'retire']);
assert.ok(broker.sent.every(x => x.id === 1 && !x.url && !x.options));
console.log('ok Chapel classic bootstrap, fixed URLs and no transfer dispatch');
