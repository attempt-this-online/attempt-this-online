#!/usr/bin/env python3
"""Link only NQP/Rakudo bytecode from a complete matching native build."""
from pathlib import Path
import shutil
import sys
rakudo, nqp, site = map(Path, sys.argv[1:])
here = Path(__file__).parent
manifest = (here / 'members.txt').read_text().splitlines()
for dest in manifest:
    if dest.startswith('nqp/lib/'):
        src = nqp / 'share' / dest
    elif dest == 'rakudo/runtime/rakudo.moarvm':
        src = rakudo / 'rakudo.moarvm'
    else:
        src = rakudo / 'blib' / dest.removeprefix('rakudo/runtime/')
    out = site / 'runtime' / dest
    out.parent.mkdir(parents=True, exist_ok=True)
    out.hardlink_to(src)
shutil.copyfile(here / 'worker.js', site / 'worker.js')
shutil.copyfile(here / 'members.txt', site / 'members.txt')
(site / 'index.html').write_text('<title>Rakudo 2026.11 Worker gate</title>\n')
