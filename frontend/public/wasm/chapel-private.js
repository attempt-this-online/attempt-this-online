// Only the Chapel page broker can start this one-shot classic Worker.
self.onmessage = ({ data, ports }) => {
  self.onmessage = null;
  if (ports.length !== 1 || data?.language !== 'chapel') throw Error('Missing Chapel broker');
  const [port] = ports;
  const workers = new Map();
  const glue = new URL('assets/chapel-private/runtime-glue.js', self.location.href).href;
  let created = 0;

  // Emscripten 3.1.69 creates a pool, then may allocate additional Workers.
  // The page, never this owner, constructs the concrete pthreads. There is
  // no nested-Worker fallback or forwarding of URLs, options or transfers.
  self.Worker = class {
    constructor(url, options) {
      if (url !== glue || options?.workerData !== 'em-pthread' || Object.keys(options).length !== 2
          || !/^em-pthread-[1-9]\d*$/.test(options.name) || created >= 24) {
        throw Error('Unsupported Chapel pthread request');
      }
      this.id = ++created;
      workers.set(this.id, this);
      port.postMessage({ kind: 'create', id: this.id });
    }

    postMessage(data, transfer) {
      if (transfer !== undefined && (!Array.isArray(transfer) || transfer.length)) {
        throw Error('Chapel pthread transfers are not supported');
      }
      port.postMessage({ kind: 'send', id: this.id, data });
    }

    terminate() {
      if (workers.delete(this.id)) port.postMessage({ kind: 'retire', id: this.id });
    }
  };
  port.onmessage = event => {
    const { id, data: message } = event.data;
    workers.get(id)?.onmessage?.({ data: message });
  };
  port.onmessageerror = () => { throw Error('Invalid Chapel relay'); };
  importScripts('assets/chapel-private/local-worker.js');
  self.onmessage({ data });
};
