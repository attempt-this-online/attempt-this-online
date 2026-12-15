#!/usr/bin/env python3
"""Probe driver, NOT a distributable general-purpose gfortran driver."""
import os, subprocess, sys
from pathlib import Path
args = sys.argv[1:]; f = next((Path(s) for s in args if Path(s).suffix.lower() in ('.f90','.f','.f95')), None)
if not f: sys.exit(1)
out = Path(args[args.index('-o')+1]) if '-o' in args else f.with_suffix('.s' if '-S' in args else '.o')
wat = out if '-S' in args else out.with_suffix('.wat')
flags = [s for s in args if s.startswith(('-f','-I','-W','-O','-g'))]
flags = [s for s in flags if s != '-I'] + ['-I'+args[n+1] for n,s in enumerate(args) if s=='-I']
if f.suffix.lower() == '.f': flags += ['-ffixed-form']
subprocess.run([os.environ['F951'],'-quiet',*flags,str(f),'-o',wat], check=True)
if '-S' not in args: subprocess.run([os.environ['WAT2WASM'],'-r','--enable-annotations',wat,'-o',out],check=True)
