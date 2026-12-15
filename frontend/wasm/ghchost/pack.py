"""Pack only the target's shared libraries, bytecode interfaces, and package DB."""
from pathlib import Path
import gzip, json, os, shutil, subprocess
from loader import specialize


def pack(root, dest, postlink, dyld, prelude):
    libs=dest/'libs'; libs.mkdir(parents=True,exist_ok=True)
    sodir=root.parent/'bridge-input'; sodir.mkdir(exist_ok=True)
    offset=0; index=[]
    with gzip.GzipFile(dest/'files.gz','wb',compresslevel=5,mtime=0) as out:
        for p in sorted(root.rglob('*')):
            if not p.is_file(): continue
            name=p.relative_to(root).as_posix()
            if p.suffix=='.so':
                dst=sodir/p.name
                if dst.exists(): raise ValueError(f'duplicate soname: {p.name}')
                shutil.copyfile(p,dst)
                with gzip.GzipFile(libs/(p.name+'.gz'),'wb',compresslevel=5,mtime=0) as f, p.open('rb') as src: shutil.copyfileobj(src,f)
                index.append([name,p.name,0]); continue
            index.append([name,offset,p.stat().st_size]); offset+=p.stat().st_size
            with p.open('rb') as src: shutil.copyfileobj(src,out)
    (dest/'index.json').write_text(json.dumps(index,separators=(',',':')))
    (dest/'dyld.mjs').write_text(specialize(dyld.read_text()))
    shutil.copyfile(prelude,dest/'prelude.mjs')
    subprocess.run(['node',Path(__file__).with_name('bridges.mjs'),sodir,postlink,dest/'bridges.mjs'],check=True)
