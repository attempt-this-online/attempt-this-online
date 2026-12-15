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
    const w=new Worker('wasm/kics.js'), streams=[[],[]]; const id=setTimeout(()=>{w.terminate();rej(Error('timeout'));},90000);
    function end(){clearTimeout(id); w.terminate();}
    w.onerror=e=>{end();rej(Error(e.message))};
    w.onmessage=({data})=>{if(data.type==='stdout'||data.type==='stderr') streams[data.type==='stderr'?1:0].push(...data.bytes);
      else {end();res({streams,...data});}};
    w.postMessage({language:'curry_kics2',code:new TextEncoder().encode(code),input:new Uint8Array(input),programArguments:args,options,timeout:45});
  }),{code,input,args,options});
  const fixture=JSON.parse(await readFile(new URL('../../../languages.json',import.meta.url))).curry_kics2.hello_world;
  const utf=s=>Array.from(Buffer.from(s));
  function expect(r,code=0){assert.equal(r.type,'done',JSON.stringify(r).slice(-200));assert.equal(r.code,code);}
  let r=await run(fixture.code);expect(r);assert.deepEqual(r.streams,[utf(fixture.output),[]]);
  r=await run('main = do\n  s <- getLine\n  putStr (reverse s)',utf('abc\n')); expect(r);assert.deepEqual(r.streams,[utf('cba'),[]]);
  r=await run('sq x = x*x\nmain = print (sq 12)');expect(r);assert.deepEqual(r.streams,[utf('144\n'),[]]);
  r=await run('main = @@)');expect(r,1);assert.match(Buffer.from(r.streams[1]).toString(),/Unexpected token/);
  r=await run(fixture.code,[],[],['-O']);assert.equal(r.type,'error');
  assert.deepEqual(outsiders,[]);console.log('PASS KiCS2: catalog bytes, stdin, function, syntax error, flags, same-origin assets');
} finally { await c.close(); await b.close(); }
