// Run against a private, isolated /ato static tree and a dedicated sandboxed albedo-test Chromium.
import assert from 'node:assert/strict';
import {readFile, writeFile} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
const {chromium} = await import(process.env.ATO_PLAYWRIGHT ? pathToFileURL(process.env.ATO_PLAYWRIGHT).href
  : new URL('../../node_modules/playwright-core/index.mjs',import.meta.url).href);
const [http,cdp] = process.argv.slice(2);
const origin = `http://127.0.0.1:${http}`;
const root = new URL('../../../languages.json',import.meta.url);
const hello = JSON.parse(await readFile(root,'utf8')).dyalog_apl.hello_world;
const browser = await chromium.connectOverCDP(`http://127.0.0.1:${cdp}`);
const context = await browser.newContext({serviceWorkers:'block'});
const log = {tests:[],request:[],response:[],blocked:[],console:[],errors:[],renderer:{}};
const opts = {language:'dyalog_apl',options:[],programArguments:[],input:[],timeout:60};
const fixture = {name:'catalog', code:hello.code, stdout:hello.output, stderr:'', status:0};
const tests = [fixture,
  {name:'rejected-options',code:'',options:['not-enabled'],reject:'options are not enabled',duplicate:true},
  {name:'rejected-nul',code:'',programArguments:['a\0b'],reject:'Invalid or oversized'},
  {name:'protocol',code:`text←⍞
⎕←text
⎕←⎕JSON ¯3↑⎕SYSTEM.CommandLine.CodeArgs
⍞←'err'
⎕OFF 37`, input:[114,101,97,100,32,109,101,10], programArguments:['','a b','--option-as-data'],
    // Dyalog echoes ⍞ input on stderr and emits an additional CR before ⎕OFF. Check both verbatim.
    stdout:'read me\r["","a b","--option-as-data"]\r\r',stderr:'read me\nerr',status:37},
  {name:'stop',code:`⎕←'armed'
wait←⎕DL 15
⎕←'late'`, stopOn:'armed\r'},
  {...fixture,name:'recovery'},
  {name:'timeout',code:hello.code,timeout:1,expectTimeout:true},
];
let sample;
try {
  await context.route('**/*',route=>{
    const req=route.request(),u=new URL(req.url());
    if(u.origin===origin&&u.pathname.startsWith('/ato/')&&['GET','HEAD'].includes(req.method()))return route.continue();
    log.blocked.push(req.url()); return route.abort();
  });
  context.on('request',req=>log.request.push({url:req.url(),method:req.method()}));
  context.on('response',resp=>log.response.push({url:resp.url(),status:resp.status(),size:resp.headers()['content-length']}));
  const page=await context.newPage();
  page.on('console',e=>log.console.push({type:e.type(),text:e.text()}));
  page.on('pageerror',e=>log.errors.push(String(e)));
  await page.goto(origin+'/ato/');
  assert.ok(await page.evaluate(()=>crossOriginIsolated));
  const system=await browser.newBrowserCDPSession(); let sampling=false;
  async function proof() {
    if(sampling)return; sampling=true;
    try { for(const {id,type} of (await system.send('SystemInfo.getProcessInfo')).processInfo) if(type==='renderer'){
      try { const s=await readFile(`/proc/${id}/status`,'utf8'), c=await readFile(`/proc/${id}/cmdline`,'utf8');
        log.renderer[id]={status:s.split('\n').filter(l=>/^(Uid|NoNewPrivs|Seccomp|Seccomp_filters):/.test(l)),argv:c.split('\0')};
      } catch(e){if(!['ENOENT','ESRCH'].includes(e.code))throw e;}
    }} finally {sampling=false;}
  }
  const sandbox=()=>Object.values(log.renderer).some(x=>x.status.some(s=>/^Uid:\s+997\s+997\s+997\s+997$/.test(s))&&
    x.status.some(s=>/^NoNewPrivs:\s+1$/.test(s))&&x.status.some(s=>/^Seccomp:\s+2$/.test(s))&&!x.argv.includes('--no-sandbox'));
  await proof(); assert.ok(sandbox(),'live sandbox proof');
  sample=setInterval(()=>proof().catch(e=>log.errors.push(String(e))),250);
  const targets=()=>system.send('Target.getTargets').then(x=>x.targetInfos.filter(t=>t.type==='worker'&&
    new URL(t.url).pathname.endsWith('/dyalog-private.js')).map(t=>t.targetId));
  for(const spec of tests){
    const {name,code,input=opts.input,options=opts.options,programArguments=opts.programArguments,timeout=60,stopOn,duplicate}=spec;
    const before=log.request.length;
    const got=await page.evaluate(({data,stopOn,duplicate})=>new Promise(resolve=>{
       const start=performance.now(),w=new Worker('/ato/wasm/dyalog-private.js');
       const stdout=[],stderr=[],terminal=[];
       let failure,mode,settle,killAt; let dead=false;
       function finish(m){
         if(dead)return; dead=true; mode=m; killAt=performance.now()-start;
         clearTimeout(timer); clearTimeout(settle); w.terminate();
         setTimeout(()=>resolve({stdout,stderr,terminal,failure,mode,killAt,elapsed:performance.now()-start}),150);
       }
       const timer=setTimeout(()=>finish('timeout'),data.timeout*1000);
       w.onerror=e=>{e.preventDefault();failure=e.message;finish('error');};
       w.onmessage=({data})=>{
         if(dead){failure='late message after worker termination';return;}
         if(data.type==='stdout'||data.type==='stderr'){
           const sink=data.type==='stdout'?stdout:stderr;
           if(!(data.bytes instanceof Uint8Array)||sink.length+data.bytes.length>128*1024||terminal.length){failure='invalid stream message';finish('error');return;}
           for(const b of data.bytes)sink.push(b);
           if(stopOn&&new TextDecoder().decode(Uint8Array.from(stdout))===stopOn)finish('stop');
         } else if(data.type==='done'||data.type==='error') {terminal.push(data);if(!settle)settle=setTimeout(()=>finish('terminal'),30);}
         else { failure='invalid worker message';finish('error'); }
       };
       w.postMessage({...data,code:new TextEncoder().encode(data.code),input:new Uint8Array(data.input)});
       if(duplicate)w.postMessage({...data,code:new TextEncoder().encode(data.code),input:new Uint8Array(data.input)});
    }),{data:{...opts,code,input,options,programArguments,timeout},stopOn,duplicate});
    const [terminal]=got.terminal;
    const active=await targets();
    const exact=(actual,want)=>Buffer.from(actual).equals(Buffer.from(want));
    const pass=!got.failure&&!active.length&&(spec.expectTimeout ? got.mode==='timeout'&&!got.terminal.length
      : stopOn ? got.mode==='stop'&&!got.terminal.length&&exact(got.stdout,stopOn)&&!got.stderr.length
      : spec.reject ? got.mode==='terminal'&&got.terminal.length===1&&terminal.type==='error'&&terminal.message.includes(spec.reject)&&
        !got.stdout.length&&!got.stderr.length&&!log.request.slice(before).some(x=>/\/(?:sdk|runtime)\/|\.erofs$|assets\.lock\.json$/.test(x.url))
      : got.mode==='terminal'&&got.terminal.length===1&&terminal.type==='done'&&terminal.code===spec.status&&
        JSON.stringify(terminal.truncated)==='[false,false]'&&exact(got.stdout,spec.stdout)&&exact(got.stderr,spec.stderr));
    const row={name,pass,active,...got}; log.tests.push(row); console.log(JSON.stringify(row));
    if(!pass)break;
  }
  clearInterval(sample); await proof();
  if(log.tests.length!==tests.length||log.tests.some(t=>!t.pass)||!sandbox()||log.errors.length||log.blocked.length) process.exitCode=1;
} catch(e){log.error=String(e); console.error(e);process.exitCode=1;}
finally {clearInterval(sample); await writeFile('dyalog-browser-receipt.json',JSON.stringify(log,null,2)+'\n'); await context.close(); await browser.close();}
