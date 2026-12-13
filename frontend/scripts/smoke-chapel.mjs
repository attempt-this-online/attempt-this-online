// Serialized by Playwright. No Node imports, raw Worker fallback, or retries.
export function runChapelSmoke({ language, fixture, base, fixtureTimeout }) {
  const deadline = performance.now() + fixtureTimeout;
  return new Promise((resolve, reject) => {
    if (language !== 'chapel' || !Number.isInteger(fixtureTimeout) || fixtureTimeout <= 0 || fixtureTimeout > 60000) {
      throw Error('Invalid Chapel fixture request');
    }
    let stop, settled = false;
    const stdout = [];
    const timer = setTimeout(expire, Math.max(0, deadline - performance.now()));
    function finish(error, result) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      // The broker itself disposes before terminal callbacks. Also dispose on
      // adapter rejection, including a timer firing while the group is live.
      try { stop?.(); } catch (failure) { reject(failure); return; }
      if (error) reject(error);
      else resolve(result);
    }
    function expire() { finish(Error('chapel timed out')); }
    function expired() {
      if (!settled && performance.now() >= deadline) expire();
      return settled;
    }
    function onMessage(data) {
      if (expired()) return;
      if (data.type === 'stdout') {
        for (const byte of data.bytes) stdout.push(byte);
      } else if (data.type === 'stderr') {
        // No decoding: even a UTF-8 BOM counts as nonempty stderr.
        finish(Error('Unexpected Chapel stderr bytes'));
      } else if (data.type === 'done' && data.phase === 'program') {
        finish(null, { code: data.code, stdout, stderr: '', truncated: data.truncated });
      } else {
        finish(Error('Expected a Chapel program terminal'));
      }
    }
    async function launch() {
      const { startChapel } = await import(new URL('wasm/assets/chapel-private/host.mjs', base).href);
      if (expired()) return;
      const encoder = new TextEncoder();
      const request = {
        language, code: encoder.encode(fixture.code), input: encoder.encode(fixture.input || ''),
        options: fixture.options || [], programArguments: fixture.arguments || [],
      };
      if (expired()) return;
      stop = startChapel({
        request, base, deadline, onMessage, onTimeout: expire,
        onStop: () => finish(Error('Unexpected Chapel Stop')),
        onError: message => finish(Error(message)),
      });
      // Construction or the admission deadline can fail synchronously.
      if (settled) stop();
      else expired();
    }
    launch().catch(error => finish(error));
  });
}
