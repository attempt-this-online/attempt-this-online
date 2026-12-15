"""Stage KiCS2 3.4.0; requires sibling assets/ghchost staged first."""
import argparse, base64, fcntl, hashlib, json, os, shutil, subprocess as sp, sys, tempfile
from pathlib import Path
import runpy
FE=Path(__file__).resolve().parents[1]; PORT=FE/'wasm/kics'; SUB='.curry/kics2-3.4.0'
archive='kics2-3.4.0-x86_64-linux.tar.gz'
PINS={
    archive: ('https://www.curry-lang.org/kics2/download/'+archive,'f5360525d09240d21d710018e3d9627d15fa605b892d7b8b6ffaa783365d3285'),
    'tree-monad-0.3.2': ('https://hackage-content.haskell.org/package/tree-monad-0.3.2.tar.gz', '4b9f05ccdbde79b1c8e82ae54bdf97d2a758fa6efbcc30dfa936e2f2ec7af650'),
    'parallel-tree-search-0.4.2': ('https://hackage-content.haskell.org/package/parallel-tree-search-0.4.2.tar.gz', '6dc98c7ab9874af1ceb7b4f32ce1b9be81350f4d35693ddaf07affd207ed2823'),
    'parallel-3.2.2.0': ('https://hackage-content.haskell.org/package/parallel-3.2.2.0.tar.gz', '170453a71a2a8b31cca63125533f7771d7debeb639700bdabdd779c34d8a6ef6'),
}

def cmd(*args, **kw): return sp.run(args,check=True,**kw)

def fetch(cache,n):
    dest=cache/n; url,h=PINS[n]
    def valid(p):
        if not p.is_file():return False
        with p.open('rb') as f:return hashlib.file_digest(f,'sha256').hexdigest()==h
    if not valid(dest):
        tmp=cache/(n+'.part');cmd('curl','-fsSL','--retry','2','--max-time','900','--proto','=https','--proto-redir','=https',url,'-o',tmp)
        if not valid(tmp):raise ValueError(n+': invalid checksum')
        tmp.replace(dest)
    return dest

def compiler_root(tmp):
    # Use ghchost's exact locked toolchain. An already extracted configured
    # toolchain may be selected to avoid unpacking a second copy.
    if 'ATO_KICS_GHC' in os.environ:
        gh=Path(os.environ['ATO_KICS_GHC']).resolve()
        if sp.check_output([gh/'bin/wasm32-wasi-ghc','--numeric-version'],text=True).strip()!='9.14.0.20251101':raise ValueError('wrong GHC ABI')
        return gh
    host=runpy.run_path(str(FE/'scripts/stage-ghchost.py')); cache=Path(os.environ.get('ATO_GHCHOST_CACHE',Path.home()/'.cache/ato-ghchost')); cache.mkdir(exist_ok=True,parents=True)
    gh=tmp/'gh'; sdk=tmp/'sdk'; gh.mkdir();sdk.mkdir()
    with (cache/'stage.lock').open('a') as lock:
        fcntl.flock(lock,fcntl.LOCK_EX)
        for p,n in [(gh,'wasm32-wasi-ghc-9.14'),(sdk,'wasi-sdk')]:cmd('tar','-xf',host['acquire'](cache,n),'-C',p,'--strip-components=1','--no-same-owner')
        cmd('unzip','-q',host['acquire'](cache,'libffi-wasm'),'-d',tmp)
    for s in ('include','lib'):shutil.copytree(tmp/'out/libffi-wasm'/s,sdk/'share/wasi-sysroot'/s/'wasm32-wasi',dirs_exist_ok=True)
    for p in (gh/'lib/settings',gh/'lib/package.conf.d/system-cxx-std-lib-1.0.conf'):
        if p.exists():p.write_text(p.read_text().replace('/home/ghc/.ghc-wasm/wasi-sdk',str(sdk)))
    cmd(gh/'bin/wasm32-wasi-ghc-pkg','recache');return gh

def stage(destination):
    bootstrap = runpy.run_path(str(PORT / 'bootstrap.py'))
    bundle = bootstrap['select'](FE)
    dest=Path(destination).resolve(); host=dest.parent/'ghchost';
    if not (host/'index.json').is_file():raise RuntimeError('stage ghchost first')
    dest.mkdir(parents=True,exist_ok=True); sources=dest/'sources';sources.mkdir(exist_ok=True); (dest/'notices').mkdir(exist_ok=True)
    cache=Path(os.environ.get('ATO_KICS_CACHE',Path.home()/'.cache/ato-kics'));cache.mkdir(parents=True,exist_ok=True)
    with tempfile.TemporaryDirectory() as td,(cache/'stage.lock').open('a') as lock:
        fcntl.flock(lock,fcntl.LOCK_EX);tmp=Path(td);gh=compiler_root(tmp); g=gh/'bin/wasm32-wasi-ghc'; k=tmp/'kc'
        dirs=[]
        for n in PINS:
            p=fetch(cache,n); out=k if n==archive else tmp/n; out.mkdir();cmd('tar','-xf',p,'-C',out,'--strip-components=1','--no-same-owner');shutil.copyfile(p,sources/(n if n==archive else n+'.tar.gz'))
            if n!=archive:dirs.append(out)
            for f in out.rglob('*'):
                if f.is_file() and f.name.upper().startswith(('LICENSE','COPYRIGHT','COPYING')):
                    dst=dest/'notices'/n/f.relative_to(out);dst.parent.mkdir(parents=True,exist_ok=True);shutil.copyfile(f,dst)
        shutil.copytree(k/'lib-trunk/src',k/'lib',dirs_exist_ok=True); paths=[p/'src' for p in sorted((k/'.cpm/packages').iterdir())]
        if bundle is None:
            bootstrap['native'](k, paths)
        else:
            bootstrap['install'](k, bundle, PINS[archive][1])
        runpy.run_path(str(PORT/'adapt.py'))['adapt'](k)
        cc=[g,'--make','-XNondecreasingIndentation','-cpp','-package','ghc','-w','-i'+':'.join(map(str,[k/'runtime',k/'runtime/idsupplyioref',k/'lib'/SUB,k/'src'/SUB,*[p/SUB for p in paths],*dirs])),'-O0']
        cmd(*cc,'-no-rtsopts','-with-rtsopts=-M192m','-optl-Wl,--max-memory=268435456','-o',tmp/'compiler.wasm',k/'boot/CompileBoot.hs',cwd=tmp)
        v=tmp/'vroot';rt=v/'tmp/kics';rt.mkdir(parents=True); db=v/'tmp/hslib/lib/package.conf.d'; shutil.copytree(gh/'lib/package.conf.d',db)
        so='libHSkics2rt-3.4.0-ghc9.14.0.20251101.so'
        cmd(*cc,'-dynamic','-shared','-fPIC','-this-unit-id','kics2rt-3.4.0','-odir',rt,'-hidir',rt,'-hisuf','dyn_hi','-osuf','dyn_o',k/'lib'/SUB/'Curry_Prelude.hs','-o',rt/so,cwd=tmp)
        deps=' '.join(next(db.glob(p+'-[0-9]*.conf')).stem for p in ('base','containers','mtl','ghc-internal','transformers','directory','ghc-prim')); (db/'kics2rt-3.4.0.conf').write_text((PORT/'package.conf.in').read_text().replace('@DEPENDS@',deps));cmd(gh/'bin/wasm32-wasi-ghc-pkg','--package-db='+str(db),'recache')
        html=k/'frontend/src/Curry/Frontend/Html/CurryHtml.hs';html.write_text(html.read_text().replace('import Data.FileEmbed','import qualified Data.ByteString as Embedded').replace('$(makeRelativeToProject "data/currysource.css" >>= embedFile)','Embedded.pack '+str(list((k/'frontend/data/currysource.css').read_bytes()))))
        cur=runpy.run_path(str(FE/'scripts/stage-curry.py')); cur['compile_frontend'](cur['load'](FE/'scripts/stage-haskell.py'),k/'frontend',dest)
        front=dest/'pakcs-frontend.wasm';runpy.run_path(str(PORT/'pack.py'))['package'](dest,k,front,tmp/'compiler.wasm',v,gh);front.unlink()
        shutil.copytree(PORT,sources/'port',dirs_exist_ok=True,ignore=shutil.ignore_patterns('__pycache__'));shutil.copyfile(__file__,sources/'stage-kics.py');shutil.copyfile(FE/'public/wasm/kics.js',sources/'kics.js')
    return {'curry_kics2':{'worker':'kics','options':False}}

if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__);parser.add_argument('destination'); print(stage(parser.parse_args().destination))
