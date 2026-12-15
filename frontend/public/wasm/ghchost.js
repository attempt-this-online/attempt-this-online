// Browser-hosted GHC. The caller owns termination/timeout and starts a fresh worker per run.
const base = './assets/ghchost/';
async function asset(name) {
  const r = await fetch(base + name);
  if (!r.ok) throw Error(`GHC asset ${name}: HTTP ${r.status}`);
  return r;
}
self.onmessage = async ({ data }) => {
  self.onmessage = null;
  try {
    if (data.language !== 'haskell' || data.options?.length) throw Error('This GHC profile accepts Haskell source, not compiler flags');
    const [{ File, Directory, PreopenDirectory }, { main, DyLDBrowserHost }, index, buf] = await Promise.all([
      import(base + 'shim.mjs'), import(base + 'dyld.mjs'), asset('index.json').then(r=>r.json()),
      asset('files.gz').then(r=>new Response(r.body.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer()),
    ]);
    const rootfs = new PreopenDirectory('/', []);
    const libraries = new Map();
    for (const [path, start, len] of index) {
      const parts = path.split('/'); let branch = rootfs.dir;
      for (const key of parts.slice(0,-1)) {
        if (!branch.contents.has(key)) branch.contents.set(key,new Directory([]));
        branch = branch.contents.get(key);
      }
      const file = new File([]);
      if (typeof start === 'string') libraries.set('/' + path, start);
      else file.data = new Uint8Array(buf,start,len);
      branch.contents.set(parts.at(-1),file);
    }
    const truncated = [false,false], counts = [0,0], buffers = [new Uint8Array(4096), new Uint8Array(4096)], used = [0,0];
    function flush(i) {
      if (used[i]) postMessage({type:['stdout','stderr'][i],bytes:buffers[i].slice(0,used[i])});
      used[i]=0;
    }
    function send(i,msg) {
      const n = Math.min(msg.length, 131072-counts[i]);
      if (msg.length>n) truncated[i]=true;
      counts[i]+=n;
      for (let p=0; p<n;) {
        const k=Math.min(n-p,buffers[i].length-used[i]);
        buffers[i].set(msg.subarray(p,p+k),used[i]); used[i]+=k; p+=k;
        if (used[i]===buffers[i].length) flush(i);
      }
    }
    const rpc = new DyLDBrowserHost({rootfs, stdout:msg=>send(0,msg), stderr:msg=>send(1,msg)});
    rpc.input = data.input;
    // Never compile from the guest-writable VFS. Paths map to frozen, same-origin modules only.
    rpc.fetchWasm = async path => {
      const name=libraries.get(path);
      if (!name) throw Error('Not a staged GHC library');
      const r=await asset('libs/'+name+'.gz');
      return new Response(r.body.pipeThrough(new DecompressionStream('gzip')), {headers:{'Content-Type':'application/wasm'}});
    };
    const ghcdir = index.find(([p])=>p.includes('/libHSbase-'))[0].split('/').slice(0,-1).join('/');
    const dyld = await main({rpc,searchDirs:['/tmp/clib','/'+ghcdir],mainSoPath:'/tmp/libplayground001.so',
      args:['code','+RTS','-c','-M192m','-RTS','--RTS',...(data.programArguments || [])],isIserv:false});
    const compile = dyld.exportFuncs.runSource;
    let code = 0;
    try { await compile(new TextDecoder('utf-8',{fatal:true}).decode(data.code)); }
    catch(e) { const status=/^ExitFailure (\d+)$/.exec(e.message); if (!status) throw e; code=Number(status[1]); }
    finally { flush(0); flush(1); }
    postMessage({type:'done',code,truncated});
  } catch(e) { postMessage({type:'error',message:String(e)}); }
};
