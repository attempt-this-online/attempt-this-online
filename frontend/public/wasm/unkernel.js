// Classic Worker compatible with frontend/lib/api.ts. Only the reviewed local profile stages its assets.
let claimed = false;
self.onmessage = async ({ data }) => {
  if (claimed) return; // a Worker owns at most one guest and one terminal response
  claimed = true;
  try {
    const { run } = await import('./assets/unkernel/run.mjs');
    const terminal = await run(data, (type, bytes) => self.postMessage({ type, bytes }, [bytes.buffer]));
    self.postMessage(terminal);
  } catch (error) {
    self.postMessage({ type: 'error', message: (error?.message || String(error)).slice(0, 2048) });
  }
};
