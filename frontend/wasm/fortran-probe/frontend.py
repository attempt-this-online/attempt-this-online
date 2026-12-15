#!/usr/bin/env python3
"""Incremental native-hosted f951 probe for the locked gcc-wasm build."""
import argparse, concurrent.futures, os, re, shutil, subprocess, sys
from pathlib import Path
p = argparse.ArgumentParser()
p.add_argument('--browser', action='store_true'); p.add_argument('source', type=Path); p.add_argument('backend', type=Path); p.add_argument('work', type=Path)
a = p.parse_args(); src, b, out = [x.resolve() for x in (a.source, a.backend, a.work)]
out.mkdir(parents=True, exist_ok=True)
os.environ['TMPDIR'] = str(out)
def guard():
    if shutil.disk_usage(out).free < 15.65*2**30 or sum(f.stat().st_size for f in out.rglob('*') if f.is_file()) > 195*2**20:
        sys.exit('disk reserve reached')
def go(cmd):
    guard(); subprocess.run(cmd, cwd=b, check=True)
source = (src/'gcc/fortran/Make-lang.in').read_text().replace('\\\n',' ')
objs = []
for var in ('F95_PARSER_OBJS', 'F95_OBJS'):
    objs += re.findall(r'fortran/([a-z0-9-]+)\.o',re.search('^'+var+r' = (.*)', source, re.M)[1])
incs = [b, src/'gcc', src/'gcc/fortran', src/'include', src/'libcpp/include', src/'libcody', src/'libdecnumber', src/'libdecnumber/dpd', b.parent/'libdecnumber', src/'libbacktrace']
cxx = 'em++' if a.browser else 'g++'
math = b.parent.parent/'math'
if a.browser: incs += [math/'include', src/'zlib', b.parent/'zlib']; os.environ['EM_FROZEN_CACHE']='1'
def build(name):
    obj = out/(name+'.o'); inp = src/('gcc/fortran/'+name+'.cc')
    if not obj.exists(): go([cxx,'-O1' if a.browser else '-O0','-DHAVE_PSIGNAL=1','-w','-DIN_GCC','-DCROSS_DIRECTORY_STRUCTURE','-DHAVE_CONFIG_H','-fno-exceptions','-fno-rtti',*['-I'+str(i) for i in incs],'-c',inp,'-o',obj])
    return obj
with concurrent.futures.ThreadPoolExecutor(2) as pool: objects = list(pool.map(build, objs))
link = (['-sMODULARIZE=1','-sEXPORT_NAME=createF951','-sFORCE_FILESYSTEM=1','-sEXPORTED_RUNTIME_METHODS=FS,callMain','-sALLOW_MEMORY_GROWTH=1','-sINITIAL_MEMORY=67108864','-sMAXIMUM_MEMORY=536870912','-sSTACK_SIZE=8388608','-sENVIRONMENT=worker','-sASSERTIONS=0','-L'+str(math/'lib')] if a.browser else ['-no-pie','-Wl,-s'])
go([cxx,*link,'-o',out/('f951.js' if a.browser else 'f951'),*objects,*'simple-diagnostic-path.o diagnostics/lazy-paths.o libbackend.a main.o libcommon-target.a libcommon.a ../libcpp/libcpp.a ../libdecnumber/libdecnumber.a -L../zlib -lz libcommon.a ../libcpp/libcpp.a ../libbacktrace/.libs/libbacktrace.a ../libiberty/libiberty.a ../libdecnumber/libdecnumber.a attribs.o -lmpc -lmpfr -lgmp -lz'.split()])
