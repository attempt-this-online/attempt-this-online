"""Stage genuine browser-hosted GHC. The argument is the assets/ghchost leaf."""
import argparse
import fcntl
import hashlib
import json
import os
import shutil
import subprocess as sp
import sys
import tempfile
from pathlib import Path

PORT=Path(__file__).resolve().parents[1]/'wasm/ghchost'
PINS=json.loads((PORT/'sources.json').read_text())

def run(*args, **kw):
    sp.run(args,check=True,**kw)

def acquire(cache,name):
    p=cache/name
    def valid(p):
        if not p.is_file(): return False
        with p.open('rb') as f: return hashlib.file_digest(f,'sha256').hexdigest()==PINS[name]['sha256']
    if not valid(p):
        with tempfile.TemporaryDirectory(dir=cache) as tmp:
            incoming=Path(tmp)/name
            run('curl','-fsSL','--retry','2','--proto','=https','--proto-redir','=https','--max-time','1800','-o',incoming,PINS[name]['url'])
            if not valid(incoming): raise ValueError(f'{name}: incorrect SHA-256')
            incoming.replace(p)
    return p

def stage(destination):
    dest=Path(destination).resolve(); dest.mkdir(exist_ok=True,parents=True)
    cache=Path(os.environ.get('ATO_GHCHOST_CACHE',Path.home()/'.cache/ato-ghchost')).resolve(); cache.mkdir(exist_ok=True,parents=True)
    with (cache/'stage.lock').open('w') as lock, tempfile.TemporaryDirectory() as tmp:
        fcntl.flock(lock,fcntl.LOCK_EX); tmp=Path(tmp)
        assets={k:acquire(cache,k) for k in PINS}
        gh,sdk=tmp/'ghc',tmp/'sdk'
        for p,k in [(gh,'wasm32-wasi-ghc-9.14'),(sdk,'wasi-sdk')]:
            p.mkdir(); run('tar','-xf',assets[k],'-C',p,'--no-same-owner','--strip-components=1')
        run('unzip','-q',assets['libffi-wasm'],'-d',tmp)
        for k in ['include','lib']:
            shutil.copytree(tmp/'out/libffi-wasm'/k,sdk/'share/wasi-sysroot'/k/'wasm32-wasi',dirs_exist_ok=True)
        for p in (gh/'lib/settings',gh/'lib/package.conf.d/system-cxx-std-lib-1.0.conf'):
            if p.exists(): p.write_text(p.read_text().replace('/home/ghc/.ghc-wasm/wasi-sdk',str(sdk)))
        run(gh/'bin/wasm32-wasi-ghc-pkg','recache')
        run(sys.executable,'-c','from build import assemble; from pathlib import Path; import sys; assemble(*map(Path,sys.argv[1:]))',gh,sdk,tmp,dest,cwd=PORT)
        notices=dest/'notices'; shutil.copytree(PORT/'notices',notices,dirs_exist_ok=True)
        for p in (gh/'share/doc').rglob('*'):
            if p.is_file() and p.name.upper().startswith(('LICENSE','COPYRIGHT','COPYING')):
                out=notices/p.relative_to(gh/'share/doc');out.parent.mkdir(parents=True,exist_ok=True);shutil.copyfile(p,out)
        sources=dest/'source'; sources.mkdir(exist_ok=True)
        for k in PINS:
            if k.endswith('-src.tar.gz'): shutil.copyfile(assets[k],sources/k)
        for k in ('Driver.hs','README.md','sources.json','bridges.mjs','build.py','pack.py','loader.py','shim.mjs'):
            shutil.copyfile(PORT/k,sources/k)
        shutil.copyfile(__file__,sources/'stage-ghchost.py')
    return {'haskell':{'worker':'ghchost','options':False}}

if __name__=='__main__':
    p=argparse.ArgumentParser(description=__doc__);p.add_argument('destination',type=Path);print(stage(p.parse_args().destination))
