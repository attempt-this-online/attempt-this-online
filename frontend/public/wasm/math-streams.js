/* Shared byte streams for the math Workers. */
const mathTokens = list => list.flatMap(arg => arg.split('\0'));
const mathAsset = name => new URL('./assets/math/' + name, self.location.href);
async function mathModule(name) {
  const response = await fetch(mathAsset(name + '.wasm'), { redirect: 'error' });
  if (!response.ok) throw new Error(`Could not load ${name} (${response.status}).`);
  return WebAssembly.compile(await response.arrayBuffer());
}
function mathStreams() {
  const limit = 128 * 1024;
  const sizes = [0, 0], truncated = [false, false];
  const buffers = [new Uint8Array(4096), new Uint8Array(4096)];
  const pending = [0, 0], sent = [false, false];
  const flush = stream => {
    if (!pending[stream]) return;
    const bytes = buffers[stream].slice(0, pending[stream]);
    self.postMessage({ type: stream ? 'stderr' : 'stdout', bytes }, [bytes.buffer]);
    pending[stream] = 0;
    sent[stream] = true;
  };
  return {
    write(fd, bytes) {
      if (fd !== 1 && fd !== 2) return;
      const stream = fd - 1;
      let remain = Math.min(bytes.length, limit - sizes[stream]);
      if (remain < bytes.length) truncated[stream] = true;
      sizes[stream] += remain;
      let pos = 0;
      while (remain) {
        const count = Math.min(remain, buffers[stream].length - pending[stream]);
        buffers[stream].set(bytes.subarray(pos, pos + count), pending[stream]);
        pending[stream] += count;
        pos += count;
        remain -= count;
        if (!sent[stream] || pending[stream] === buffers[stream].length) flush(stream);
      }
    },
    done(code) {
      flush(0);
      flush(1);
      self.postMessage({ type: 'done', code, truncated });
    },
    error(error) {
      flush(0);
      flush(1);
      self.postMessage({ type: 'error', message: error instanceof Error ? error.message : String(error) });
    },
  };
}
