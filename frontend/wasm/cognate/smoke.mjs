// Usage: ATO_TEST_URL=http://localhost:8000 ATO_TEST_CDP=http://localhost:9222 node frontend/wasm/cognate/smoke.mjs [upstream-dir]
import {chromium} from 'playwright-core';
import assert from 'node:assert/strict';
import {readFile, readdir} from 'node:fs/promises';
import path from 'node:path';
const base=process.env.ATO_TEST_URL;
const cases=[
  ['catalog', 'Print "Hello, World!"', 'Hello, World!\n'],
  ['stdin/argv', 'Print Input; Print Parameters;', "word\n('foo', 'bar')\n", 'word\n', ['foo','bar']],
  ['record', 'Type Pair has A and B; Print A Pair 17 "b";', '17\n'],
  ['undefined', 'Print MissingWord', '', '', [], 1],
  ['truncate', 'Times 15000 (Print "abcdefghijk");', 'abcdefghijk\n'.repeat(15000).slice(0,131072)],
];
if(process.argv[2]) {
  const dir=path.join(process.argv[2],'tests');
  for(const name of (await readdir(dir)).filter(n=>n.endsWith('.cog')).sort()) {
    let source=await readFile(path.join(dir,name),'utf8'), input='';
    if(name==='io.cog') { source=source.replace('tests/io.txt','/ATO/input'); input=await readFile(path.join(dir,'io.txt'),'utf8'); }
    cases.push([name,source,null,input]);
  }
}
const browser=process.env.ATO_TEST_CDP?await chromium.connectOverCDP(process.env.ATO_TEST_CDP):await chromium.launch({executablePath:process.env.ATO_CHROMIUM,chromiumSandbox:true});
try {
 const page=await browser.newPage(); await page.goto(base);
 for(const [name,source,expected,input='',args=[],code=0] of cases) {
   const result=await page.evaluate(({source,input,args})=>new Promise((resolve,reject)=>{
     const w=new Worker(new URL('wasm/cognate-wasi.js',location.href));let out='',err='';
     const timer=setTimeout(()=>{w.terminate();reject(Error('timeout'));},45000);
     const stop=()=>{clearTimeout(timer);w.terminate()};
     w.onerror=e=>{stop();reject(Error(e.message))};
     w.onmessage=({data:d})=>{if(d.type==='stdout')out+=new TextDecoder().decode(d.bytes); else if(d.type==='stderr')err+=new TextDecoder().decode(d.bytes); else {stop();resolve({out,err,...d})}};
     w.postMessage({language:'cognate',code:new TextEncoder().encode(source),input:new TextEncoder().encode(input),options:[],programArguments:args,timeout:45});
   }),{source,input,args});
   assert.equal(result.code,code,result.err || result.message);assert.deepEqual(result.truncated,[name==='truncate',false]);
   if(expected===null){assert.match(result.out,/^PASS:/m);assert.doesNotMatch(result.out,/^FAIL:/m)}else assert.equal(result.out,expected);
   if(code) assert.match(result.err,/undefined word/);else assert.equal(result.err,'');
   console.log(`ok ${name}`);
 }
} finally { await browser.close(); }
