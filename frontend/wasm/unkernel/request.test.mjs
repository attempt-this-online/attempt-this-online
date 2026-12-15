import test from 'node:test';
import assert from 'node:assert/strict';
import { forward, normalize, outputLimit } from './request.mjs';

const empty = new Uint8Array();
const base = { language: 'node', code: empty, input: empty, options: [], programArguments: [] };
test('finite timeout, raw input, empty argument, UTF-8 bytes and BOM are preserved', () => {
  const input = Uint8Array.of(0, 0xff);
  const req = normalize({ ...base, input, options: [''], programArguments: [Uint8Array.of(0xef, 0xbb, 0xbf), 'λ'] });
  assert.equal(req.timeout, 60);
  assert.equal(req.input, input);
  assert.deepEqual(req.optionsFile, Uint8Array.of(0));
  assert.deepEqual(req.argumentsFile, Uint8Array.of(0xef, 0xbb, 0xbf, 0, 0xce, 0xbb, 0));
});
test('reject bad encodings, NUL, unsupported input and an unbounded request', () => {
  assert.throws(() => normalize({ ...base, programArguments: [Uint8Array.of(0xff)] }), /Non-UTF-8/);
  assert.throws(() => normalize({ ...base, options: ['\ud800'] }), /Unsupported/);
  assert.throws(() => normalize({ ...base, options: ['a\0b'] }), /NUL/);
  assert.throws(() => normalize({ ...base, timeout: 61 }), /Timeout/);
  assert.throws(() => normalize({ ...base, code: 'not bytes' }), /bytes/);
  assert.throws(() => normalize({ ...base, input: new Uint8Array(65536), options: [''] }), /Invalid/);
});
test('SBCL preserves separate option and argument vectors and rejects arbitrary argv bytes', () => {
  const request = { ...base, language: 'sbcl', options: ['--eval', '(princ 73)'], programArguments: ['--eval', '', 'λ'] };
  const req = normalize(request);
  assert.deepEqual(req.options, request.options);
  assert.deepEqual(req.programArguments, request.programArguments);
  assert.throws(() => normalize({ ...request, programArguments: [Uint8Array.of(0xff)] }), /Non-UTF-8/);
});
test('Factor transmits raw code/input and preserves its argument vectors', () => {
  const request = { ...base, language: 'factor', code: Uint8Array.of(0xff), input: Uint8Array.of(0, 0x80),
    options: ['-ato-option=73'], programArguments: ['-ato-option=97', '', 'λ', 'a b'] };
  const req = normalize(request);
  assert.equal(req.code, request.code);
  assert.equal(req.input, request.input);
  assert.deepEqual(req.options, request.options);
  assert.deepEqual(req.programArguments, request.programArguments);
  assert.throws(() => normalize({ ...request, programArguments: [Uint8Array.of(0xff)] }), /Non-UTF-8/);
});
test('draining one saturated pipe does not lower the other pipe limit', async () => {
  const stream = (length, fill) => new ReadableStream({ start(c) { c.enqueue(new Uint8Array(length).fill(fill)); c.close(); } });
  const sizes = { stdout: 0, stderr: 0 };
  const emit = (type, bytes) => { sizes[type] += bytes.length; };
  assert.deepEqual(await Promise.all([
    forward(stream(outputLimit + 3, 0), 'stdout', emit), forward(stream(outputLimit, 255), 'stderr', emit),
  ]), [true, false]);
  assert.deepEqual(sizes, { stdout: outputLimit, stderr: outputLimit });
});
