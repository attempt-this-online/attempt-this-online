// One verified, private compiler package per isolated Chapel Worker.
(() => {
  'use strict';
  const size = 8857785;
  const digest = '647979e19395112b9b326dd03797a96dec08838a7939bb7612e259ccf98ad2ba';
  const expected = new URL('assets/chapel-private/compiler/emit-gate.data', self.location.href).href;
  async function prepare(chunks) {
    if (!Array.isArray(chunks) || chunks.length !== 181) throw Error('missing package chunks');
    const bytes = new Uint8Array(size);
    let next = 0;
    for (const chunk of chunks) {
      const count = Math.min(49152, size - next);
      if (typeof chunk !== 'string' || chunk.length !== 4 * Math.ceil(count / 3)) throw Error('package chunk length');
      const binary = atob(chunk);
      if (binary.length !== count || btoa(binary) !== chunk) throw Error('package encoding');
      for (let i = 0; i < count; ++i) bytes[next++] = binary.charCodeAt(i);
    }
    if (next !== size) throw Error('package incomplete');
    const sha = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
    if (Array.from(sha, x => x.toString(16).padStart(2, '0')).join('') !== digest) throw Error('package digest');
    return start(bytes.buffer);
  }
  function start(buffer) {
    let invoked = false;
    return function compile(factory, options) {
      if (invoked) throw Error('duplicate compiler start');
      invoked = true;
      if ('getPreloadedPackage' in options) throw Error('duplicate package hook');
      let calls = 0;
      function getPreloadedPackage(name, length) {
        if (++calls !== 1) throw Error('duplicate package request');
        if (name !== expected || length !== size) throw Error('unexpected package URL or size');
        const result = buffer;
        buffer = null;
        return result;
      }
      const promise = factory({...options, getPreloadedPackage});
      if (calls !== 1 || buffer !== null) throw Error('missing package request');
      return promise;
    };
  }
  Object.defineProperty(self, 'prepareChapelPackage', {value: prepare});
})();
