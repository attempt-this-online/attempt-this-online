import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright-core';
const base=process.env.ATO_TEST_URL;
if (!base) throw Error('Set ATO_TEST_URL to a local static site');
const b=process.env.ATO_TEST_CDP ? await chromium.connectOverCDP(process.env.ATO_TEST_CDP)
  : await chromium.launch({executablePath:process.env.ATO_CHROMIUM,chromiumSandbox:true});
const c=await b.newContext();
try {
  const outsiders=[]; c.on('request',r=>{if(new URL(r.url()).origin!==new URL(base).origin || r.url().includes('/api/')) outsiders.push(r.url())});
  const page=await c.newPage(); await page.goto(base);
  const run=(code,input=[],args=[], options=[])=>page.evaluate(({code,input,args,options})=>new Promise((res,rej)=>{
    const w=new Worker('wasm/nibbles.js'), streams=[[],[]]; const id=setTimeout(()=>{w.terminate();rej(Error('timeout'));},45000);
    function end(){clearTimeout(id); w.terminate();}
    w.onerror=e=>{end();rej(Error(e.message))};
    w.onmessage=({data})=>{if(data.type==='stdout'||data.type==='stderr') streams[data.type==='stderr'?1:0].push(...data.bytes);
      else {end();res({streams,...data});}};
    w.postMessage({language:'nibbles',code:new TextEncoder().encode(code),input:new Uint8Array(input),programArguments:args,options,timeout:45});
  }),{code,input,args,options});
  const fixture=JSON.parse(await readFile(new URL('../../../languages.json',import.meta.url))).nibbles.hello_world;
  const utf=s=>Array.from(Buffer.from(s));
  function expect(r,code=0){assert.equal(r.type,'done',JSON.stringify(r).slice(-200));assert.equal(r.code,code);}
  const output = (r,stream=0) => Buffer.from(r.streams[stream]).toString();
  let r=await run(fixture.code);expect(r);assert.deepEqual(r.streams,[utf(fixture.output),utf('size = 26 nibbles (13.0 bytes)\n')]);
  r=await run('+_',utf('1 2 3\n'));expect(r);assert.equal(output(r),'6\n');
  r=await run('$',[],['"two words"'],['-r']);expect(r);assert.equal(output(r),'two words\n');
  r=await run('`; 100 $ 1 +@-$2 @-$1');expect(r);assert.equal(output(r),'927372692193078999176\n');
  r=await run(';');expect(r,1);assert.match(output(r,1),/may not end with a save op/);
  r=await run(fixture.code,[],[],['-hs']);expect(r);assert.equal(output(r),'');
  r=await run(fixture.code,[],[],['-v']);expect(r);assert.equal(output(r),'nibbles 1.01\n');
  r=await run(fixture.code,[],[],['-e']);expect(r);assert.equal(output(r),fixture.code+' \n');
  r=await run(fixture.code,[],[],['-c']);expect(r);assert.match(output(r,1),/wrote 13 bytes to \/ATO\/code.nbb/);
  r=await run(fixture.code,[],['-v']);assert.equal(r.type,'error');
  assert.deepEqual(outsiders,[]); console.log('PASS Nibbles 1.01: original ATO fixture, stdin, argv, memoization, diagnostics, modes, and same-origin assets');
} finally { await c.close(); await b.close(); }
