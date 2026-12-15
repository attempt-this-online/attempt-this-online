#!/usr/bin/env python3
"""Stage from locked local prebuilts and the (read-only) GCC ABI site's seven assets."""
import argparse, gzip, hashlib, json, shutil
from pathlib import Path
p=argparse.ArgumentParser(); p.add_argument('gcc_abi_site',type=Path); p.add_argument('output',type=Path); a=p.parse_args()
here=Path(__file__).resolve().parent; lock=json.loads((here/'lock.json').read_text()); a.output.mkdir(parents=True,exist_ok=False)
def verify(path, digest):
    with path.open('rb') as f:
        if hashlib.file_digest(f,'sha256').hexdigest() != digest: raise ValueError(f'wrong digest: {path}')
for name,digest in lock['site'].items():
    out=a.output/name; packed=here/'prebuilt'/(name+'.gz')
    if packed.name in lock['prebuilt']:
        verify(packed,lock['prebuilt'][packed.name]);
        with gzip.open(packed,'rb') as r, out.open('wb') as w: shutil.copyfileobj(r,w)
    else:
        source=(a.gcc_abi_site/name).resolve(); verify(source,digest); out.symlink_to(source)
    verify(out,digest)
shutil.copyfile(here/'worker.js',a.output/'worker.js'); (a.output/'index.html').write_text('<!doctype html><meta charset=utf-8><title>GNU Fortran probe</title>')
