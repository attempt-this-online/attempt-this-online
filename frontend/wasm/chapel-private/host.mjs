// Only for the private Chapel 2.8 / Emscripten 3.1.69 profile. This module
// runs in the page, both bundled in the editor and imported by the smoke test.
const COOLDOWN = 3500;
const MAX_THREADS = 24;
const MAX_STREAM = 128 * 1024;
let active = false;
let retryAt = 0;
let interruptions = 0;

// No handles, programs or output survive disposal. This backoff is a rate
// limit, NOT an acknowledgement that the browser has destroyed the threads.
export function chapelAdmission() {
  return {
    active,
    waitMs: Math.max(0, retryAt - performance.now()),
    retry: interruptions > 0,
    blocked: interruptions >= 2,
  };
}

function check(ok) {
  if (!ok) throw Error('Unsupported Chapel worker message');
}

function fields(value, ...names) {
  check(value && Object.keys(value).length === names.length
    && names.every(name => Object.hasOwn(value, name)));
}

const word = n => Number.isInteger(n) && n >= -2147483648 && n <= 4294967295;
const pointer = n => word(n) && n > 0 && n < 67108864;

// A concrete Worker may run multiple pthreads. A newly allocated worker can
// receive run before loaded, and an owner-side join can recycle a pthread
// without sending cleanupThread. Never infer handle lifetime from these.
function toThread(slot, data) {
  if (data.cmd === 'load') {
    fields(data, 'cmd', 'workerID', 'handlers', 'wasmMemory', 'wasmModule');
    check(!slot.handlers && Number.isInteger(data.workerID) && data.workerID > 0
      && data.workerID <= MAX_THREADS && data.wasmModule instanceof WebAssembly.Module
      && data.wasmMemory instanceof WebAssembly.Memory
      && data.wasmMemory.buffer instanceof SharedArrayBuffer
      && data.wasmMemory.buffer.byteLength === 67108864);
    check(Array.isArray(data.handlers) && data.handlers.length <= 4
      && data.handlers.every(h => ['onExit', 'onAbort', 'print', 'printErr'].includes(h)));
    slot.handlers = new Set(data.handlers);
    check(slot.handlers.size === data.handlers.length);
  } else {
    check(slot.handlers);
    if (data.cmd === 'run') {
      fields(data, 'cmd', 'start_routine', 'arg', 'pthread_ptr');
      check(word(data.start_routine) && data.start_routine > 0 && word(data.arg) && pointer(data.pthread_ptr));
    } else {
      check(data.cmd === 'checkMailbox');
      if (Object.hasOwn(data, 'targetThread')) mailbox(data);
      else fields(data, 'cmd');
    }
  }
  slot.worker.postMessage(data);
}

function mailbox(data) {
  fields(data, 'cmd', 'targetThread');
  check(pointer(data.targetThread));
}

function fromThread(slot, data) {
  check(slot.handlers);
  if (data.cmd === 'loaded') {
    fields(data, 'cmd');
    check(!slot.loaded);
    slot.loaded = true;
    return;
  }
  check(slot.loaded);
  switch (data.cmd) {
    case 'checkMailbox': mailbox(data); break;
    case 'cleanupThread':
      fields(data, 'cmd', 'thread');
      check(pointer(data.thread));
      break;
    case 'callHandler':
      fields(data, 'cmd', 'handler', 'args');
      check(slot.handlers.has(data.handler) && Array.isArray(data.args) && data.args.length <= 4);
      for (const arg of data.args) {
        check(word(arg) || (typeof arg === 'string' && arg.length <= MAX_STREAM));
        if (typeof arg === 'string') slot.remaining -= arg.length;
      }
      check(slot.remaining >= 0);
      break;
    // This build uses synchronous pthreadCreateProxied (empty transfer
    // list). No generic spawn, alert, transferred ports or page callbacks.
    default: check(false);
  }
}

function admit(request, retry) {
  const state = chapelAdmission();
  if (state.active || state.blocked || state.waitMs || (state.retry && retry !== true)) {
    throw Error('Chapel unavailable: check the cleanup notice before retrying');
  }
  if (!globalThis.crossOriginIsolated || !globalThis.crypto?.subtle
      || !globalThis.DecompressionStream || !globalThis.SharedArrayBuffer
      || !globalThis.WebAssembly?.Memory || !globalThis.MessageChannel || !globalThis.Worker) {
    throw Error('Chapel needs an isolated browser with shared Wasm memory and Web Crypto');
  }
  const { language, code, input, options, programArguments: args } = request;
  if (language !== 'chapel' || !(code instanceof Uint8Array) || code.length > 256 * 1024 || code.includes(0)
      || !(input instanceof Uint8Array) || input.length > 1024 * 1024 || !Array.isArray(options) || options.length
      || !Array.isArray(args) || args.length > 256
      || args.some(s => typeof s !== 'string' || s.length > 32768 || s.includes('\0'))
      || args.reduce((n, s) => n + new TextEncoder().encode(s).length, 0) > 32768) {
    throw Error('Unsupported Chapel options, arguments or input size');
  }
}

export function startChapel({ request, base, deadline, retry = false, onMessage, onError, onTimeout, onStop }) {
  if (![onMessage, onError, onTimeout, onStop].every(fn => typeof fn === 'function')) {
    throw Error('Missing Chapel lifecycle callback');
  }
  admit(request, retry);
  const root = new URL(base);
  if (root.origin !== location.origin || !/^https?:$/.test(root.protocol) || root.search || root.hash
      || root.username || root.password || !root.pathname.endsWith('/') || !Number.isFinite(deadline)) {
    throw Error('Invalid Chapel launch');
  }
  const end = Math.min(deadline, performance.now() + 60000);
  const ownerURL = new URL('wasm/chapel-private.js', root);
  const threadURL = new URL('wasm/assets/chapel-private/runtime-glue.js', root);
  const channel = new MessageChannel();
  const port = channel.port1;
  const slots = new Map();
  const bytes = { stdout: 0, stderr: 0 };
  let owner, timer, created = 0, messages = 0, closed = false;
  active = true;

  function terminate(worker) {
    worker.onmessage = worker.onerror = worker.onmessageerror = null;
    worker.terminate();
  }

  // Each invocation has a fresh port, slot map and closure. Invalidate
  // first: even an already queued create cannot escape into a later group.
  function settle(callback, value, completed = false) {
    if (closed) return;
    closed = true;
    clearTimeout(timer);
    window.removeEventListener('pagehide', stop);
    port.onmessage = port.onmessageerror = null;
    port.close();
    channel.port2.close();
    let failed = false;
    for (const { worker } of slots.values()) {
      try { terminate(worker); } catch { failed = true; }
    }
    slots.clear();
    if (owner) {
      try { terminate(owner); } catch { failed = true; }
      owner = null;
    }
    active = false;
    interruptions = failed ? 2 : completed ? 0 : interruptions + 1;
    retryAt = interruptions ? performance.now() + COOLDOWN : 0;
    if (failed) onError('Chapel cleanup failed; close this tab');
    else callback(value);
  }
  function stop() { settle(onStop); }
  function timeout() { settle(onTimeout); }
  function expired() {
    if (!closed && performance.now() >= end) timeout();
    return closed;
  }
  function fault(event) {
    event?.preventDefault?.();
    if (!expired()) settle(onError, 'Chapel worker or thread relay failed');
  }
  function listen(target, handle) {
    target.onmessageerror = fault;
    target.onmessage = event => {
      if (expired()) return;
      try {
        check(++messages <= 65536 && !event.ports?.length);
        handle(event.data);
      } catch { fault(); }
    };
  }

  function relay(message) {
    const { kind, id, data } = message;
    if (kind === 'create') {
      fields(message, 'kind', 'id');
      check(id === created + 1 && id <= MAX_THREADS);
      created = id;
      const worker = new Worker(threadURL, { name: `em-pthread-${id}` });
      const slot = { worker, remaining: MAX_STREAM };
      slots.set(id, slot);
      worker.onerror = fault;
      listen(worker, reply => {
        if (!slots.has(id)) return;
        fromThread(slot, reply);
        if (!expired()) port.postMessage({ id, data: reply });
      });
      return;
    }
    const slot = slots.get(id);
    check(slot);
    if (kind === 'retire') {
      fields(message, 'kind', 'id');
      terminate(slot.worker);
      slots.delete(id);
    } else {
      fields(message, 'kind', 'id', 'data');
      check(kind === 'send');
      toThread(slot, data);
    }
  }

  function receive(data) {
    switch (data.type) {
      case 'stdout': case 'stderr':
        fields(data, 'type', 'bytes');
        check(data.bytes instanceof Uint8Array && data.bytes.length > 0
          && data.bytes.buffer instanceof ArrayBuffer && data.bytes.buffer.byteLength === data.bytes.length);
        bytes[data.type] += data.bytes.length;
        check(bytes[data.type] <= MAX_STREAM);
        onMessage(data);
        break;
      case 'done':
        check(Number.isInteger(data.code) && Array.isArray(data.truncated) && data.truncated.length === 2
          && data.truncated.every(t => typeof t === 'boolean'));
        settle(onMessage, data, data.phase !== 'runtime');
        break;
      case 'error':
        check(typeof data.message === 'string' && data.message.length <= MAX_STREAM);
        settle(onError, data.message);
        break;
      default: check(false);
    }
  }

  try {
    window.addEventListener('pagehide', stop);
    timer = setTimeout(timeout, Math.max(0, end - performance.now()));
    if (!expired()) {
      listen(port, relay);
      owner = new Worker(ownerURL);
      owner.onerror = fault;
      listen(owner, receive);
      const { language, code, input, options, programArguments } = request;
      if (!expired()) owner.postMessage({ language, code, input, options, programArguments }, [channel.port2]);
    }
  } catch { fault(); }
  return stop;
}
