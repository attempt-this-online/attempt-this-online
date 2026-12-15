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
    const w=new Worker('wasm/ghchost.js'), streams=[[],[]]; const id=setTimeout(()=>{w.terminate();rej(Error('timeout'));},45000);
    function end(){clearTimeout(id); w.terminate();}
    w.onerror=e=>{end();rej(Error(e.message))};
    w.onmessage=({data})=>{if(data.type==='stdout'||data.type==='stderr') streams[data.type==='stderr'?1:0].push(...data.bytes);
      else {end();res({streams,...data});}};
    w.postMessage({language:'haskell',code:new TextEncoder().encode(code),input:new Uint8Array(input),programArguments:args,options,timeout:45});
  }),{code,input,args,options});
  const fixture=JSON.parse(await readFile(new URL('../../../languages.json',import.meta.url))).haskell.hello_world;
  const utf=s=>Array.from(Buffer.from(s));
  function expect(r,code=0){assert.equal(r.type,'done',JSON.stringify(r).slice(-200));assert.equal(r.code,code);}
  let r=await run(fixture.code);expect(r);assert.deepEqual(r.streams,[utf(fixture.output),[]]);
  r=await run('import qualified Data.ByteString as B\nimport System.Environment\nimport System.IO\nmain=do{x<-B.getContents;B.putStr(B.reverse x);getArgs >>= hPrint stderr}',[0,255,170],['','a b','+RTS','-RTS']);
  expect(r);assert.deepEqual(r.streams,[[170,255,0],utf('["","a b","+RTS","-RTS"]\n')]);
  r=await run('main = 42');expect(r,1);assert.match(Buffer.from(r.streams[1]).toString(),/No instance/);
  r=await run('import System.Exit\nmain=exitWith (ExitFailure 17)');expect(r,17);
  r=await run('import qualified Data.ByteString as B\nimport System.IO\nmain=B.putStr (B.replicate 131074 65) >> B.hPut stderr (B.replicate 131073 66)');
  expect(r);assert.deepEqual(r.truncated,[true,true]);assert.deepEqual(r.streams.map(s=>s.length),[131072,131072]);
  r=await run('main = pure ()',[],[],['-O']);assert.equal(r.type,'error');
  assert.deepEqual(outsiders,[]);console.log('PASS haskell: catalog fixture, binary stdin/stdout, argv, diagnostics, exit, both caps, flags and same-origin assets');
} finally { await c.close(); await b.close(); }
