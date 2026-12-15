import { request, forward } from './request.mjs';

const prefix = '/opt/mdyalog/21.0/64/unicode';
const setup = `mkdir -p /ATO
mount -t tmpfs -o size=32m,nodev,nosuid tmpfs /ATO
cp /ato-stage/code /ato-stage/input /ato-stage/options /ato-stage/arguments /ATO/
cp /ato-stage/runner /ATO/default_runner
cp /ato-stage/yargs /ATO/yargs
chmod 0555 /ATO/yargs /ATO/default_runner
ln -s /ATO/default_runner /ATO/runner
ln -s /bin/bash /ATO/bash
ln -s /opt/mdyalog/21.0/64/unicode/scriptbin/dyalogscript /usr/bin/dyalogscript
mkdir /ATO/context /ATO/home
chown 1000:1000 /ATO/code /ATO/context /ATO/home
chmod 0644 /ATO/code
[ "$(ls /sys/class/net)" = lo ]`;

async function pinned(name,pin) {
  const r = await fetch(new URL('./'+name,import.meta.url),{redirect:'error'});
  if (!r.ok || Number(r.headers.get('content-length')) !== pin.size || pin.size > 12*2**20 || !r.body) throw Error(`bad asset response: ${name}`);
  const reader = r.body.getReader(), data = new Uint8Array(pin.size);
  let off=0;
  try { for (;;) { const {value,done}=await reader.read(); if(done)break; if(value.length>data.length-off)throw Error('oversize asset'); data.set(value,off); off+=value.length; } }
  finally {await reader.cancel(); reader.releaseLock();}
  if(off!==data.length)throw Error('incomplete asset');
  const hex=[...new Uint8Array(await crypto.subtle.digest('SHA-256',data))].map(x=>x.toString(16).padStart(2,'0')).join('');
  if(hex!==pin.sha256)throw Error(`asset mismatch: ${name}`);
  return data;
}
export async function run(value, emit) {
  const data = request(value); // Reject invalid requests before importing any runtime assets.
  if (!self.crossOriginIsolated || typeof WebAssembly.Suspending !== 'function' ||
      typeof WebAssembly.promising !== 'function') throw Error('Dyalog requires cross-origin isolation and JSPI');
  const {default: lock} = await import('./assets.lock.json', {with: {type: 'json'}});
  if (lock.release_ready !== false) throw Error('Dyalog must stay private');
  const {createKernel, MemoryFs} = await import('./sdk/dist/web.mjs');
  const runtime = new MemoryFs();
  for (const [name,pin] of Object.entries(lock.runtime)) {
    const mode = name === 'dyalog' || name === 'scriptbin/dyalogscript' ? 0o555 : 0o444;
    runtime.writeFile('/' + name, await pinned('runtime/' + name,pin), {mode});
  }
  const stage = new MemoryFs({code:data.code, input:data.input, options:new Uint8Array(), arguments:data.args,
    runner:await pinned('runner',lock.runner), yargs:await pinned('yargs',lock.yargs)});
  const vm = await createKernel({distro:new URL('./debian.erofs',import.meta.url).href,
    cpus:1,worker:false,memoryMiB:384,memoryFallbackMiB:[]});
  try {
    if (vm.net || vm.stats().net || vm.stats().cpus !== 1) throw Error('Unexpected Dyalog guest devices');
    await vm.mount(prefix,runtime,{readOnly:true,timeout:12000});
    await vm.mount('/ato-stage',stage,{readOnly:true,timeout:12000});
    const result = await vm.exec('/bin/sh',['-euc',setup],{user:'root',timeout:10000,maxBuffer:8192});
    if (result.exitCode !== 0 || result.stderr.length) throw Error('Dyalog guest setup failed: ' + result.stderr.slice(0,1024));
    // Bash executes the untouched ATO runner. Only that runner adds LF to the writable code file,
    // changes directory, calls the pinned original yargs and opens /ATO/input as regular stdin.
    const child = await vm.spawn('/ATO/bash',['/ATO/runner'],{user:'user',cwd:'/ATO',
      env:{HOME:'/ATO/home',PATH:'/usr/bin:/bin'},pty:false,timeout:10000});
    const [stdout,stderr,ended] = await Promise.all([
      forward(child.stdout,'stdout',emit),forward(child.stderr,'stderr',emit),child.ended,child.stdin.close(),
    ]);
    if (ended.type !== 'exit' && ended.type !== 'signal') throw Error('Dyalog process did not exit');
    return {type:'done',code:ended.type==='exit'?ended.code:128+ended.signal,truncated:[stdout,stderr]};
  } finally {
    vm.stop();
    await vm.exited;
  }
}
