// Only applied to the exact upstream generated loader used by this private probe.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

export const upstreamDigest = 'a5ec05444ffa907afea63a64ed599b479896f8a5f6fced268576bb9578d4180c';
export function probeLoader(source) {
  assert.equal(createHash('sha256').update(source).digest('hex'), upstreamDigest);
  function replace(from, to) {
    assert.equal(source.split(from).length, 2, `one locked patch anchor: ${from}`);
    source = source.replace(from, to);
  }
  replace(`output(fd, sources.map((source) => decoder.decode(source.slice(), { stream: true })).join(''));`,
          'output(fd, sources);');
  // Deliberately do not run the published notebook UI or its host bindings.
  replace('const host = { call: null,', 'const host = { compiledModules: 0, call: null,');
  replace(`      host.make(['load', new Uint8Array(memory.buffer, Number(bytes), Number(length)).slice(), places]);`,
          `      host.make(['load', new Uint8Array(memory.buffer, Number(bytes), Number(length)).slice(), places]);
      host.compiledModules++;`);
  replace('           snapshot };', '           snapshot, compiledModules: () => host.compiledModules };');
  replace('      post,\n      url,', '      post() {},\n      url: () => 0n,');
  replace('    trampoline, callback, post, url, reserve, load,',
          '    trampoline, callback, post() {}, url: () => 0n, reserve, load,');
  return source;
}
