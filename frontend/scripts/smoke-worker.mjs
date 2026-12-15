// Serialized by Playwright; this function runs in the page, not Node.
export function runSmokeWorker({ language, runtime, fixture, base, fixtureTimeout }) {
  return new Promise((resolve, reject) => {
    const deadline = performance.now() + fixtureTimeout;
    const worker = new Worker(new URL(`wasm/${runtime.worker}.js`, base));
    function expire() { finish(); reject(Error(`${language} timed out`)); }
    const timer = setTimeout(expire, Math.max(0, deadline - performance.now()));
    const out = [], err = [];
    let done = false, stopped = false;
    function finish() {
      if (stopped) return;
      stopped = true;
      clearTimeout(timer);
      worker.terminate();
    }
    worker.onerror = event => { finish(); reject(Error(event.message)); };
    worker.onmessage = async ({ data }) => {
      if (done) { finish(); reject(Error('Unexpected message after done')); return; }
      if (performance.now() >= deadline) return expire();
      switch (data.type) {
        case 'stdout': for (const byte of data.bytes) out.push(byte); break;
        case 'stderr': for (const byte of data.bytes) err.push(byte); break;
        case 'error': finish(); reject(Error(data.message)); break;
        case 'done': {
          done = true;
          if (language === 'elm') {
            // Playwright needs the live Worker to read its importScripts response.
            // Do not clear the original timer or grant a separate verification window.
            let verified;
            try {
              verified = await globalThis.verifyElmImport();
            } catch (error) {
              finish(); reject(Error('Elm import verification failed', { cause: error })); return;
            }
            if (stopped) return;
            if (performance.now() >= deadline) return expire();
            if (!verified) { finish(); reject(Error('Unverified Elm import')); return; }
          }
          finish();
          const decode = bytes => new TextDecoder().decode(Uint8Array.from(bytes));
          resolve({ code: data.code, stdout: out, stderr: decode(err), truncated: data.truncated });
          break;
        }
        default: finish(); reject(Error('Unexpected message'));
      }
    };
    worker.postMessage({
      language, recipe: runtime.recipe,
      code: new TextEncoder().encode(fixture.code),
      input: new TextEncoder().encode(fixture.input || ''),
      options: fixture.options || [], programArguments: fixture.arguments || [],
      timeout: Math.ceil(fixtureTimeout / 1000),
    });
  });
}
