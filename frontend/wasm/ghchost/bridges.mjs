// Build-time only. Make JSFFI imports from the pinned libraries, not from guest files.
import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
const [dir, postlink, output] = process.argv.slice(2);
const { parseRecord } = await import(pathToFileURL(postlink));
const funcs = [];
for (const name of (await fs.readdir(dir)).sort()) {
  const b = await fs.readFile(path.join(dir,name));
  let p = 8;
  function leb(){ let n=0,s=0,c; do {c=b[p++];n+=(c&127)*2**s;s+=7;} while(c&128); return n; }
  const imports = new Map();
  while (p < b.length) {
    const kind = b[p++], len = leb(), end = p+len;
    if (kind === 0) {
      const n = leb(), section = b.toString('utf8',p,p+n); p+=n;
      if (section === 'ghc_wasm_jsffi') {
        const strs=b.toString('utf8',p,end).split('\0');
        for (let i=0;i+2<strs.length;i+=3) imports.set(strs[i],parseRecord(strs.slice(i,i+3)));
      }
    }
    p=end;
  }
  funcs.push(JSON.stringify(name)+':(__exports,__ghc_wasm_jsffi_dyld,__ghc_wasm_jsffi_finalization_registry)=>({'+Array.from(imports,([k,v])=>JSON.stringify(k)+':'+v).join(',\n')+'})');
}
await fs.writeFile(output,'export default {'+funcs.join(',\n')+'};\n');
