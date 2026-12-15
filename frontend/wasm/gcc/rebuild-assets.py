"""Pack cc1 (after applying cc1-output.patch + relink-large.sh) and the WASI assembler."""
from pathlib import Path
import gzip
import json
import shutil
import sys

host, native, assembler, output = map(Path, sys.argv[1:])
output.mkdir(parents=True, exist_ok=True)
shutil.copyfile(host / 'cc1', output / 'cc1.js')
for src, name in [(host/'cc1.wasm', 'cc1.wasm.gz'), (assembler, 'wat2wasm.wasm.gz')]:
    with src.open('rb') as raw, gzip.GzipFile(str(output/name), 'wb', mtime=0) as out:
        shutil.copyfileobj(raw, out)
headers = {p.name: p.read_text() for p in sorted((native / 'include').glob('*.h'))}
(output / 'gcc-headers.json.gz').write_bytes(gzip.compress(json.dumps(headers, separators=(',', ':')).encode(), mtime=0))
