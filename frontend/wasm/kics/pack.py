"""Package KiCS2's compiled commands and sealed GHC runtime library."""
import base64, json, gzip, shutil, subprocess as sp
from pathlib import Path
PORT=Path(__file__).resolve().parent
SUB='.curry/kics2-3.4.0'
def writegz(path,data):
    with gzip.GzipFile(path,'wb',compresslevel=5,mtime=0) as f:f.write(data)
def filepack(path,entries):
    writegz(path,json.dumps({k:base64.b64encode(v.read_bytes()).decode() for k,v in entries.items()}).encode())
def package(dest, k, frontend,compiler,vroot,gh):
    dest=Path(dest);dest.mkdir(exist_ok=True,parents=True); lib=k/'lib'; pre=lib/SUB
    # Public profile includes Prelude, the source language's implicit library.
    filepack(dest/'parser.gz',{'/lib/Prelude.curry':lib/'Prelude.curry',**{'/lib/'+SUB+'/Prelude.'+e:pre/('Prelude.'+e) for e in ('icurry','fint')}})
    filepack(dest/'backend.gz',{'/kics2rc.default':k/'kics2rc.default','/lib/Prelude.afcy':pre/'Prelude.afcy',**{'/lib/'+SUB+'/Curry_Prelude.'+e:pre/('Curry_Prelude.'+e) for e in ('nda','hs','info')}})
    for name,p in [('frontend',frontend),('compiler',compiler)]:writegz(dest/(name+'.wasm.gz'),p.read_bytes())
    rt=vroot/'tmp/kics'; so,=rt.glob('*.so'); writegz(dest/'runtime.so.gz',so.read_bytes()); filepack(dest/'extra.gz',{str(p.relative_to(vroot)):p for p in [vroot/'tmp/hslib/lib/package.conf.d/package.cache',*rt.rglob('*.dyn_hi')]})
    # Generate JSFFI bridges from trusted staging inputs as ghchost does. Never
    # dynamically load an SO from user-modifiable Wasm filesystem contents.
    from tempfile import TemporaryDirectory
    with TemporaryDirectory() as td:
        (Path(td)/so.name).symlink_to(so.resolve());sp.run(['node',PORT.parent/'ghchost/bridges.mjs',td,gh/'lib/post-link.mjs',dest/'bridges.mjs'],check=True)
    ghstage=dest.parent/'ghchost'
    dy=(ghstage/'dyld.mjs').read_text().replace('./prelude.mjs','../ghchost/prelude.mjs').replace('./shim.mjs','../ghchost/shim.mjs').replace('import bridges from "./bridges.mjs";', 'import baseBridges from "../ghchost/bridges.mjs"; import extraBridges from "./bridges.mjs"; const bridges={...baseBridges,...extraBridges};');(dest/'dyld.mjs').write_text(dy)
    host=(PORT.parents[1]/'public/wasm/ghchost.js').read_text()
    patch=(PORT/'overlay.js').read_text().replace('SONAME',so.name)
    for a,b in [("import(base + 'shim.mjs')","import('../ghchost/shim.mjs')"),("import(base + 'dyld.mjs')","import('./dyld.mjs')"),('const truncated',patch+'\n    const truncated'),("const r=await asset('libs/'+name+'.gz');", "const r=name==='kics-runtime'?await fetch('./assets/kics/runtime.so.gz'):await asset('libs/'+name+'.gz');"),("searchDirs:['/tmp/clib'", "searchDirs:['/tmp/kics','/tmp/clib'")]:
        if host.count(a)!=1:raise ValueError('incompatible ghchost: '+a)
        host=host.replace(a,b)
    (dest/'host.js').write_text(host)
