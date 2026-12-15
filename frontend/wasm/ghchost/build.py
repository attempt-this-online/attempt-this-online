from pathlib import Path
import shutil, os, subprocess
from pack import pack

PORT=Path(__file__).resolve().parent

def assemble(gh,sdk,tmp,dest):
    gh=Path(gh); sdk=Path(sdk); lib=gh/'lib'; cc=gh/'bin/wasm32-wasi-ghc'; syslib=sdk/'share/wasi-sysroot/lib/wasm32-wasi'
    env=os.environ | {'PATH':str(sdk/'bin')+':'+os.environ['PATH']}
    vroot=tmp/'root'; root=vroot/'tmp'; ghlib=root/'hslib/lib'; ghlib.mkdir(parents=True)
    clib=root/'clib'; clib.mkdir()
    for name in ['libc.so','libffi.so','libc++.so','libc++abi.so','libdl.so']:
        shutil.copyfile(syslib/name,clib/name)
    # GHC also prefixes "lib" to some imported names verbatim.
    for name in ['libdl.so','libc++abi.so']:
        shutil.copyfile(clib/name,clib/('lib'+name))
    shutil.copyfile(PORT/'Driver.hs',tmp/'Driver.hs')
    subprocess.run([cc,'-v0','-package','ghc','-shared','-dynamic','-O1','Driver.hs','-o',root/'libplayground001.so'],cwd=tmp,env=env,check=True)
    shutil.copyfile(lib/'settings',ghlib/'settings'); shutil.copytree(lib/'package.conf.d',ghlib/'package.conf.d')
    for p in (lib/'wasm32-wasi-ghc-9.14.0.20251101-e4ad').rglob('*'):
        if p.name=='DerivedConstants.h' or p.name.endswith('.dyn_hi') and not p.name.endswith('.p_dyn_hi') or p.suffix=='.so' and '_p-' not in p.name and '_debug' not in p.name:
            out=ghlib/p.relative_to(lib); out.parent.mkdir(parents=True,exist_ok=True); shutil.copyfile(p,out)
    pack(vroot,dest,lib/'post-link.mjs',lib/'dyld.mjs',lib/'prelude.mjs')
    shutil.copyfile(PORT/'shim.mjs',dest/'shim.mjs')
