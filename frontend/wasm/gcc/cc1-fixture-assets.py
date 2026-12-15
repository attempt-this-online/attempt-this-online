"""Prepare volatile, fixed-input browser-hosted GCC probe assets."""

import argparse
import base64
import json
from pathlib import Path
import shutil

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('native_gcc', type=Path, help='Native gcc build subdirectory (target internal headers)')
parser.add_argument('browser_gcc', type=Path, help='Browser gcc build subdirectory (cc1 launcher and module)')
parser.add_argument('sdk', type=Path, help='WASI SDK 34.0 Preview 1 headers/resources')
parser.add_argument('site', type=Path, help='Existing ABI probe site')
args = parser.parse_args()

recipe = Path(__file__).resolve().parent
catalog = json.loads((recipe.parents[2] / 'languages.json').read_text())

def encode(data):
    return base64.b64encode(data).decode('ascii')

headers = {}
for prefix, root in (
    ('gcc', args.native_gcc / 'include'),
    ('clang', args.sdk / 'lib/clang/23/include'),
    ('wasi', args.sdk / 'share/wasi-sysroot/include/wasm32-wasip1'),
):
    if not root.is_dir():
        raise SystemExit(f'Missing target header directory: {root}')
    for path in sorted(root.rglob('*')):
        if path.is_file() and path.suffix in {'.h', '.def'}:
            headers[f'/headers/{prefix}/{path.relative_to(root).as_posix()}'] = encode(path.read_bytes())
if '/headers/gcc/stddef.h' not in headers or '/headers/wasi/stdio.h' not in headers:
    raise SystemExit('GCC built-in headers or SDK libc headers not found')
headers['/ATO/code.c'] = encode(catalog['c_gcc']['hello_world']['code'].encode())
shutil.copyfile(args.browser_gcc / 'cc1', args.site / 'cc1.js')
shutil.copyfile(args.browser_gcc / 'cc1.wasm', args.site / 'cc1.wasm')
(args.site / 'cc1-input.json').write_text(json.dumps(headers, separators=(',', ':')))
