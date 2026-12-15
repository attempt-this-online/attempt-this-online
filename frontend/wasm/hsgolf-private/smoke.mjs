import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright-core';

const base = new URL(process.env.ATO_TEST_URL);
assert.equal(base.hostname, '127.0.0.1', 'Run on a private loopback site');
if (!base.pathname.endsWith('/')) base.pathname += '/';
const b = process.env.ATO_TEST_CDP ? await chromium.connectOverCDP(process.env.ATO_TEST_CDP)
  : await chromium.launch({executablePath: process.env.ATO_CHROMIUM, chromiumSandbox: true});
const context = await b.newContext();
try {
  const outsiders = [];
  await context.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin === base.origin && !url.pathname.includes('/api/')) return route.continue();
    outsiders.push(url.href);
    return route.abort();
  });
  const page = await context.newPage();
  await page.goto(base.href);
  async function run(spec) {
    const observed = page.waitForEvent('worker');
    const result = page.evaluate(({workerURL, spec}) => new Promise((resolve, reject) => {
      const worker = new Worker(workerURL), streams = [[], []];
      const timer = setTimeout(() => { finish(); reject(Error('Husk timeout')); }, 45_000);
      function finish() { clearTimeout(timer); worker.terminate(); }
      worker.onerror = e => { finish(); reject(Error(e.message)); };
      worker.onmessage = ({data}) => {
        if (data.type === 'stdout' || data.type === 'stderr') {
          const bytes = data.bytes;
          if (!(bytes instanceof Uint8Array)) { finish(); reject(Error('Expected byte chunks')); return; }
          const stream = streams[data.type === 'stderr' ? 1 : 0];
          for (const byte of bytes) stream.push(byte);
          if (spec.cancel && data.type === 'stdout') { finish(); resolve({type: 'cancelled', streams}); }
        } else { finish(); resolve({...data, streams}); }
      };
      const encode = x => typeof x === 'string' ? new TextEncoder().encode(x) : Uint8Array.from(x);
      worker.postMessage({language: 'husk', code: encode(spec.code), input: encode(spec.input ?? []),
        options: spec.options ?? [], programArguments: spec.args ?? [], timeout: 45});
    }), {workerURL: new URL('wasm/husk.js', base).href, spec});
    const worker = await observed;
    await Promise.all([result, new Promise(resolve => {
      if (!page.workers().includes(worker)) resolve();
      else worker.once('close', resolve);
    })]);
    return result;
  }
  const bytes = value => Array.from(Buffer.from(value));
  const okay = stdout => ({type: 'done', code: 0, truncated: [false, false], streams: [bytes(stdout), []]});
  const fixture = JSON.parse(await readFile(new URL('../../../languages.json', import.meta.url))).husk.hello_world;
  assert.deepEqual(await run(fixture), okay(fixture.output));
  assert.deepEqual(await run({code: '+2 3'}), okay('5'));
  assert.deepEqual(await run({code: '+', args: ['2', '3']}), okay('5'));
  assert.deepEqual(await run({code: 'I', args: ['"é"'], options: ['-o', 'custom.hs'], input: [255, 0, 10]}), okay('é'));
  assert.deepEqual(await run({code: 'I', args: ['']}), okay(''));
  assert.deepEqual(await run({code: '¤»\n', options: ['-tb']}), okay([0, 255, 10]));
  const capped = await run({code: '»'.repeat(131073), options: ['-tb']});
  assert.deepEqual(capped, {...okay(Buffer.alloc(131072, 255)), truncated: [true, false]});
  const invalid = await run({code: '☃'});
  assert.equal(invalid.type, 'done');
  assert.equal(invalid.code, 0);
  assert.deepEqual(invalid.truncated, [false, false]);
  assert.deepEqual(invalid.streams[1], []);
  assert.match(Buffer.from(invalid.streams[0]).toString(), /unexpected/);
  const badOption = await run({code: '+2 3', options: ['--does-not-exist']});
  assert.equal(badOption.type, 'done');
  assert.equal(badOption.code, 0);
  assert.match(Buffer.from(badOption.streams[0]).toString(), /unrecognized option/);
  const cancelled = await run({code: 'N', cancel: true});
  assert.equal(cancelled.type, 'cancelled');
  assert.equal(Buffer.from(cancelled.streams[0]).subarray(0, 7).toString(), '[1,2,3,');
  assert.deepEqual(await run(fixture), okay(fixture.output));
  assert.deepEqual(outsiders, []);
  console.log('PASS private Husk: catalog bytes, original argv, raw translation and cap, parser and option diagnostics, cancellation after output, fresh worker, loopback only');
} finally { await context.close(); await b.close(); }
