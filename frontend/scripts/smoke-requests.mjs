import { createHash } from 'node:crypto';

// Raku imports its same-origin moar.js fetch through a temporary object URL.
// Chromium reports this importScripts request as "other", not "script".
export function isRakuGlue(request, base, expectedHash) {
  return isPinnedBlob(request, base, expectedHash);
}

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

export async function isPinnedBlob(request, base, expectedHash, expectedLength) {
  const prefix = `blob:${base.origin}/`;
  const url = request.url();
  if (!url.startsWith(prefix) || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(url.slice(prefix.length)) ||
      request.method() !== 'GET' || request.resourceType() !== 'other') return false;
  try {
    const response = await request.response();
    if (response?.status() !== 200 || response.headers()['content-type'] !== 'text/javascript') return false;
    if (expectedLength !== undefined && (request.redirectedFrom() || request.redirectedTo() ||
      response.url() !== url || response.headers()['content-encoding'] ||
      response.headers()['content-length'] !== String(expectedLength))) return false;
    const body = await response.body();
    return (expectedLength === undefined || body.length === expectedLength) && sha256(body) === expectedHash;
  } catch {
    return false;
  }
}

export function isPreviewRequest(url, base) {
  return ['http:', 'https:'].includes(url.protocol) && url.origin === base.origin &&
    url.pathname.startsWith(base.pathname) && !url.pathname.includes('/api/');
}

// Elm imports its freshly optimized compiled.js. Two independent cold compilations
// of this catalog fixture produced the same raw pre-import bytes. On input drift,
// review and reproduce the pins; never learn them from the request under test.
export function elmGate({ base, fixture, worker, source, page }) {
  if (worker !== 'elm-cli' ||
      sha256(JSON.stringify(fixture)) !== '713f470082a7bfc84a9ae61b1aea48646aebc9e4156c2169c39f2c76db15292d' ||
      sha256(source) !== '20ecdd83ff8679789cff0e4b9c168c0dfc342097923b8bcd8baae60084fdb739') {
    throw Error('Review Elm fixture and worker before accepting a compiled.js import');
  }
  const expectedWorker = new URL('wasm/elm-cli.js', base).href;
  const expectedHash = '0be7843ef32c16f35c7bce32fb2cab73f532c476fccf0c4a55fef622406236ce';
  let check, closed = false, verified = false;
  return {
    observe(request) {
      if (closed || check) return false;
      try {
        const frame = request.frame();
        if (!frame || frame !== page.mainFrame() || frame.isDetached()) return false;
        const workers = page.workers();
        if (workers.length !== 1 || workers[0].url() !== expectedWorker) return false;
      } catch {
        // Missing frame attribution (e.g. service worker) must escape the gate.
        return false;
      }
      check = isPinnedBlob(request, base, expectedHash, 61032).catch(() => false);
      return true;
    },
    get verified() { return verified; },
    async verify() {
      if (closed) return false;
      closed = true;
      verified = await (check ?? false);
      return verified;
    },
  };
}
