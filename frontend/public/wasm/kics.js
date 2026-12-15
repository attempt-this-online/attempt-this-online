/* global importScripts, runWasiSync */
'use strict';
importScripts('wasi-host.js');
// A single disposable worker runs two WASI commands, then GHC's bytecode interpreter.
const kbase = './assets/kics/';
const kdec = new TextDecoder('utf-8', { fatal: true });
async function kresponse(name) {
  const r = await fetch(kbase + name, {redirect:'error'});
  if (!r.ok) throw Error(`KiCS2 asset ${name}: HTTP ${r.status}`);
  return new Response(r.body.pipeThrough(new DecompressionStream('gzip')));
}
async function kmodule(name) {return WebAssembly.compile(await (await kresponse(name)).arrayBuffer());}
async function kfiles(name) {
  const entries = Object.entries(await (await kresponse(name)).json());
  return new Map(entries.map(([p,b])=>[p,Uint8Array.from(atob(b),c=>c.charCodeAt(0))]));
}
self.onmessage = async ({data}) => {
  self.onmessage = null;
  try {
    if (data.language !== 'curry_kics2' || data.options?.length) throw Error('This KiCS2 profile does not accept compiler flags');
    const [fs,fe] = await Promise.all([kfiles('parser.gz'),kmodule('frontend.wasm.gz')]);
    fs.set('/code.curry', data.code);
    // Compiler diagnostics are bounded independently of input size, including
    // when the compiler exits without producing a module.
    const diag=new Uint8Array(131072); let count=0, clipped=false;
    function write(_fd, b) {const n=Math.min(131072-count,b.length);if(n)diag.set(b.subarray(0,n),count);clipped ||= n<b.length;count+=n;}
    function failure(code) {if(count)postMessage({type:'stderr',bytes:diag.slice(0,count)});postMessage({type:'done',code:code||1,truncated:[false,clipped]});}
    const parsed = runWasiSync(fe,{args:['frontend','--type-annotated-flat','-D__KICS2__=304','-Wnone','-q','-o','.curry/kics2-3.4.0','-i/lib','code'],files:fs,write});
    const af=parsed.readFile('/.curry/kics2-3.4.0/code.afcy');
    if(parsed.code || !af) {failure(parsed.code);return;}
    const [backend,kc] = await Promise.all([kfiles('backend.gz'),kmodule('compiler.wasm.gz')]);
    backend.set('/code.afcy',af);
    const compiled=runWasiSync(kc,{args:['kics2c','-v0','-i/lib','code.afcy'],env:['HOME=/home','KICS2HOME=/','LANG=C.UTF-8'],directories:['/home'],files:backend,write});
    const hs=compiled.readFile('/.curry/kics2-3.4.0/Curry_code.hs');
    if(compiled.code || !hs) {failure(compiled.code);return;}
    // KiCS2 emits a CPP conditional only to select a warning pragma. No CPP
    // executable exists in the interpreter; replace this fixed generated header.
    const generated=kdec.decode(hs); const start=generated.indexOf('module Curry_code (');
    if(start<0) throw Error('Unexpected KiCS2 output module');
    const body=generated.slice(start); const end=body.indexOf(') where');
    if(end<0) throw Error('Unexpected KiCS2 output header');
    const source=generated.slice(0,start).replace('{-# LANGUAGE CPP #-}','').replace(/#if __GLASGOW_HASKELL__ >= 800[\s\S]*?#endif/,'')+'module Main where'+body.slice(end+7)+'\nmain = evalDIO d_C_main\n';
    importScripts(kbase+'host.js');
    await self.onmessage({data:{...data,language:'haskell',code:new TextEncoder().encode(source)}});
  } catch(e) {postMessage({type:'error',message:String(e)});}
};
