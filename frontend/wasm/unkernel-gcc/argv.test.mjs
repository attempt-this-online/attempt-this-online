import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';

// Exercise the actual classic Worker without executing a guest or fetching assets.
const source = await readFile(new URL('../../public/wasm/unkernel-gcc.js', import.meta.url), 'utf8');
const sandbox = vm.createContext({
  self: {location: {href: 'https://local.invalid/wasm/unkernel-gcc.js'}, fetch() {}, postMessage() {}},
  URL, TextEncoder, Uint8Array,
});
const {checkRequest} = vm.runInContext(source + '\n({checkRequest})', sandbox);
const base = {language: 'gdc', code: new Uint8Array(), input: new Uint8Array(),
  timeout: 60, options: [], programArguments: []};
const pack = (options = [], programArguments = []) => checkRequest({...base, options, programArguments});

assert.deepEqual([...pack().options], []);
assert.deepEqual([...pack([], ['']).args], [0]);
assert.deepEqual([...pack(['', '', 'x']).options], [0, 0, 120, 0]);
assert.deepEqual([...pack(['a🛰'], ['🦀', '']).options], [97, 240, 159, 155, 176, 0]);
assert.deepEqual([...pack(['a🛰'], ['🦀', '']).args], [240, 159, 166, 128, 0, 0]);
assert.deepEqual([...pack([], ['\ufffd']).args], [239, 191, 189, 0]);
for (const malformed of ['\ud800', '\udc00', 'ab\udbff', '\udfffok', '\ud800x', '\udc00\ud800', '🐈\udc00', '\0']) {
  assert.throws(() => pack([malformed]), /Invalid GNU argument/);
  assert.throws(() => pack([], [malformed]), /Invalid GNU argument/);
}
assert.equal(pack(['a'.repeat(16378)], ['🦀']).args.length, 5);
assert.throws(() => pack(['a'.repeat(16379)], ['🦀']), /exceed 16 KiB/);
assert.throws(() => pack([], Array(129).fill('')), /Too many GNU arguments/);
console.log('GNU argv keeps empty/astral bytes exact, rejects lone surrogates and NUL, and preserves limits');
