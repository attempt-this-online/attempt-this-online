// Local-only Whisk Julia 1.12.7.
'use strict';

// A normal fetch failure (DNS, routing etc.) is not evidence of sandboxing.
// This fixed same-origin route must serve 200 outside the worker policy.
async function requireNetworkDeny() {
  const canary = new URL('./assets/julia/julia-1.12.7-4dcbe8fe/canary.txt', self.location.href).href;
  let timeout, onViolation;
  try {
    const enforced = new Promise((resolve, reject) => {
      onViolation = event => {
        const connect = event.originalPolicy.split(';').map(part => part.trim())
          .find(part => /^connect-src(?:\s|$)/i.test(part));
        if (event.effectiveDirective === 'connect-src' && event.disposition === 'enforce'
            && event.blockedURI === canary && /^connect-src\s+'none'$/i.test(connect ?? '')) resolve();
      };
      addEventListener('securitypolicyviolation', onViolation);
      timeout = setTimeout(() => reject(Error('Julia worker requires enforced connect-src \'none\' on julia.js')), 1000);
    });
    const blocked = fetch(canary, {cache: 'no-store', credentials: 'omit', redirect: 'error'}).then(
      () => { throw Error('Julia worker requires enforced connect-src \'none\' on julia.js'); },
      () => undefined,
    );
    await Promise.all([enforced, blocked]);
  } finally {
    clearTimeout(timeout);
    removeEventListener('securitypolicyviolation', onViolation);
  }
}

self.onmessage = async ({ data }) => {
  self.onmessage = null;
  try {
    const { language, code, input, options, programArguments } = data;
    if (language !== 'julia' || !(code instanceof Uint8Array) || !(input instanceof Uint8Array)
        || !Array.isArray(options) || !Array.isArray(programArguments)) throw Error('Invalid Julia Worker request');
    if (options.length) throw Error('Julia interpreter options are not supported');
    if (programArguments.some(arg => typeof arg !== 'string' || arg.includes('\0')))
      throw Error('Julia arguments must be strings without NUL bytes');
    if (!WebAssembly.Suspending || !WebAssembly.promising || !WebAssembly.compileStreaming || !self.DecompressionStream)
      throw Error('Julia needs WebAssembly memory64, JSPI and streaming Wasm/gzip support (Chromium 137+)');
    await requireNetworkDeny();
    // The generated manifest contains only literal imports of pinned payload modules.
    const { runJulia } = await import('./assets/julia/julia-1.12.7-4dcbe8fe/run.mjs');
    await runJulia({code, input, args: programArguments});
  } catch (error) {
    self.postMessage({type: 'error', message: error?.message || String(error)});
  }
};
