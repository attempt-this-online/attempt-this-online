// Private Husk worker. The caller owns cancellation and starts a fresh worker per run.
'use strict';
importScripts('./wasi-host.js');
const huskBase = './assets/husk-private/';
async function huskAsset(name, limit) {
  const r = await fetch(huskBase + name, {redirect: 'error'});
  if (!r.ok) throw Error(`Missing Husk asset: ${name}`);
  const bytes = new Uint8Array(await r.arrayBuffer());
  if (!bytes.length || bytes.length > limit) throw Error(`Invalid Husk asset size: ${name}`);
  return bytes;
}
self.onmessage = async ({data}) => {
  self.onmessage = null;
  try {
    const validArgs = args => Array.isArray(args) && args.every(x => typeof x === 'string' && !x.includes('\0'));
    if (data?.language !== 'husk' || !(data.code instanceof Uint8Array) || !(data.input instanceof Uint8Array) ||
        !validArgs(data.options) || !validArgs(data.programArguments)) throw Error('Invalid Husk request');
    const handoff = '/ATO/tmp/handoff-' + crypto.randomUUID();
    const [wasm, dict] = await Promise.all([huskAsset('husk.wasm', 32 * 2**20), huskAsset('revdictionary.tsv', 12_009_774)]);
    const files = new Map([['/ATO/code', data.code], ['/ATO/input', data.input], ['/revdictionary.tsv', dict]]);
    const counts = [0, 0], truncated = [false, false];
    const result = runWasiSync(await WebAssembly.compile(wasm), {
      files, directories: ['/ATO/tmp'], stdin: data.input,
      env: ['TMPDIR=/ATO/tmp', 'ATO_HUSK_HANDOFF=' + handoff],
      args: ['husk', '-u', ...data.options, '-f', '/ATO/code', ...data.programArguments],
      write(fd, b) {
        const i = fd - 1;
        const n = Math.min(131072 - counts[i], b.length);
        counts[i] += n;
        truncated[i] ||= n < b.length;
        if (n) {
          const bytes = b.slice(0, n);
          postMessage({type: i ? 'stderr' : 'stdout', bytes}, [bytes.buffer]);
        }
      },
    });
    const record = result.readFile(handoff);
    // Inference, translation and parser errors normally exit in the generator.
    if (result.code || !record) {
      postMessage({type: 'done', code: result.code, truncated});
      return;
    }
    const [outfile, ...argv] = new TextDecoder('utf-8', {fatal: true, ignoreBOM: true}).decode(record).split('\0');
    const hs = result.readFile(outfile);
    if (!hs) throw Error('Missing generated Husk program');
    importScripts(huskBase + 'host.js');
    await self.onmessage({data: {language: 'haskell', code: hs, input: data.input, options: [],
      programArguments: argv, huskOutputState: {counts, truncated}}});
  } catch (e) { postMessage({type: 'error', message: String(e)}); }
};
