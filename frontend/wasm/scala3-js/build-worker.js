import {ScalaToolchain} from '/dist/toolchain/host/toolchain.js';
const text=async path=>{const r=await fetch(path); if(!r.ok)throw Error(path);return r.text();};
const b64=data=>{let s='';for(let i=0;i<data.length;i+=32768)s+=String.fromCharCode(...data.subarray(i,i+32768));return btoa(s);};
self.onmessage=async({data})=>{
 try{
  const mark=phase=>postMessage({type:'progress',phase});
  const tools=await ScalaToolchain.load({manifestUrl:'/build-manifest.json',onProgress:mark});
  const built=await tools.compile({'Bridge.scala':await text('/Bridge.scala')});
  if(!built.ok){postMessage({type:'error',phase:'compiler-bridge',diagnostics:built.diagnostics,output:built.output});return;}
  mark('compile-generic-transport');
  const helper=await tools.compile({'AtoByteStreams.scala':await text('/AtoByteStreams.scala')});
  if(!helper.ok){postMessage({type:'error',phase:'compiler-transport',diagnostics:helper.diagnostics,output:helper.output});return;}
  const parts=[...built.irFiles];
  if(typeof tools.fs?.readBytes!=='function') throw Error('Pinned MEMFS readBytes API unavailable');
  for(const [name, pin] of Object.entries(data.deps)){
   mark('read-linker-dep '+name);
   const raw=tools.fs.readBytes('/lib/'+name);
   if(!(raw instanceof Uint8Array)||raw.length!==pin.bytes) throw Error('Pinned MEMFS length/type mismatch '+name);
   const hex=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',raw))).map(b=>b.toString(16).padStart(2,'0')).join('');
   if(hex!==pin.sha256) throw Error('Pinned MEMFS SHA256 mismatch '+name);
   mark('verified-memfs '+name+' '+hex);
  }
  const sha=async bytes=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))).map(b=>b.toString(16).padStart(2,'0')).join('');
  mark('read verified IR bundle index');
  async function asset(path){const r=await fetch(path,{redirect:'error'});if(!r.ok)throw Error(path+' '+r.status);return new Uint8Array(await r.arrayBuffer());}
  const metadata=await asset('/linker-ir.json');
  if(await sha(metadata)!==data.packManifestSha)throw Error('wrong linker IR manifest digest');
  const index=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(metadata));
  const pack=await asset('/linker-ir.pack');
  if(pack.length!==index.bundle_bytes||pack.length>64*1024*1024||await sha(pack)!==index.bundle_sha256)throw Error('wrong linker IR bundle');
  const seen=new Set();let consumed=0;
  for(const entry of index.members){
   if(!(entry.archive in data.deps)||!(/^(?:[A-Za-z0-9_$+.-]+\/)*[A-Za-z0-9_$+.-]+\.sjsir$/.test(entry.path))||entry.path.split('/').some(p=>p==='.'||p==='..')||seen.has(entry.path)) throw Error('bad linker IR member path');
   if(entry.offset!==consumed||!Number.isSafeInteger(entry.bytes)||entry.bytes<1||entry.bytes>2*1024*1024||consumed+entry.bytes>pack.length)throw Error('bad linker IR member bounds');
   const ir=pack.subarray(consumed,consumed+entry.bytes);
   if(await sha(ir)!==entry.sha256)throw Error('bad linker IR member digest '+entry.path);
   seen.add(entry.path);consumed+=entry.bytes;
   parts.push({path:'/maven/'+entry.path,bytes:ir});
  }
  if(consumed!==pack.length||seen.size!==data.memberCount)throw Error('incomplete linker IR bundle');
  mark('verified all '+seen.size+' packed linker IR members');
  mark('bootstrap-link-bridge');
  const link=await tools.link(parts,{target:'js'});
  if(typeof link.code!=='string'||!link.code.includes('linkAtoMain'))throw Error('missing bridge JS export');
  postMessage({type:'built',code:link.code,helper:helper.irFiles.map(e=>({path:e.path,b64:b64(e.bytes)})),compileMs:built.durationMs,helperMs:helper.durationMs,linkMs:link.durationMs});
 }catch(e){postMessage({type:'error',message:String(e),stack:String(e?.stack||'')});}
};
