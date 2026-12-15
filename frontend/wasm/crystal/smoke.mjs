import {chromium} from 'playwright-core';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
const fixture=JSON.parse(await readFile(new URL('../../../languages.json',import.meta.url))).crystal.hello_world;
const cases=[
 {name:'catalog', src:fixture.code, out:fixture.output},
 {name:'bytes/argv/exit',src:'STDERR.puts ARGV[0]; IO.copy(STDIN, STDOUT); exit 7',input:[0,255,194,10],args:['multi word'],out:[0,255,194,10],err:'multi word\n',status:7},
 {name:'define',src:'puts {{ flag?(:my_flag) }}',options:['-Dmy_flag'],out:'true\n'},
 {name:'compiler error',src:'puts UndefinedCrystalConstant',out:'',err:/undefined constant/i,status:1},
 {name:'truncate',src:'print "a" * 140000',out:'a'.repeat(131072),truncated:true},
];
const browser=await chromium.connectOverCDP(process.env.ATO_TEST_CDP);
try {const page=await browser.newPage();await page.goto(process.env.ATO_TEST_URL);
 for (const c of cases) {
 const r=await page.evaluate(c=>new Promise((resolve,reject)=>{
  const w=new Worker(new URL('wasm/crystal-wasi.js',location.href));const out=[],err=[];
  const timer=setTimeout(()=>{w.terminate();reject(Error('timeout'));},90000);
  w.onerror=e=>{clearTimeout(timer);w.terminate();reject(Error(e.message))};
  w.onmessage=({data:d})=>{if(d.type==='done'){clearTimeout(timer);w.terminate();resolve({...d,out,err})}else if(d.type==='stdout'||d.type==='stderr'){for(const b of d.bytes)(d.type==='stdout'?out:err).push(b)}};
  w.postMessage({language:'crystal', code:new TextEncoder().encode(c.src),input:Uint8Array.from(c.input??[]),options:c.options??[],programArguments:c.args??[]});
 }),{src:c.src,input:c.input,options:c.options,args:c.args});
 const err=Buffer.from(r.err).toString();assert.equal(r.code,c.status??0,err);assert.deepEqual(Buffer.from(r.out),Buffer.from(c.out));
 if(c.err instanceof RegExp)assert.match(err,c.err);else assert.equal(err,c.err??'');
 assert.deepEqual(r.truncated,[!!c.truncated,false]);console.log('ok '+c.name);
 }
}finally{await browser.close()}
