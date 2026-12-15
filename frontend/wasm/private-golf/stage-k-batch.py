"""Stage this exact K experiment for a private loopback browser; never fetch assets."""
import argparse
import hashlib
import json
import os
import shutil
import tempfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
FRONT = HERE.parents[1]
MIN_FREE = int(15.6 * 2**30)
NOTICE = 'Private modern K batch experiment. Original catalog fixture fails. No verified redistribution grant.'
LOCK = json.loads((HERE / 'ktye-lock.json').read_text())


def sha256(path):
    with path.open('rb') as f:
        return hashlib.file_digest(f, 'sha256').hexdigest()


parser = argparse.ArgumentParser(description=NOTICE)
parser.add_argument('destination', type=Path, help='new directory outside checkout')
parser.add_argument('--k-assets', required=True, type=Path, help='existing private output of stage.py --k-c')
args = parser.parse_args()
site = args.destination.resolve()
if (os.getenv('ATO_PRIVATE_GOLF') != '1' or site.exists() or site.is_relative_to(FRONT.parent)
        or args.k_assets.resolve().is_relative_to(FRONT.parent)):
    parser.error('require ATO_PRIVATE_GOLF=1, private input(s), and a new site outside checkout')
free = shutil.disk_usage('/').free
if free < MIN_FREE + 64 * 2**20:
    parser.error('low disk: refusing private stage')

with tempfile.TemporaryDirectory(dir=site.parent) as tmp:
    root = Path(tmp) / 'site'
    root.mkdir(mode=0o700)
    (root / 'index.html').write_text('<!doctype html><title>Private K batch experiment</title>' + NOTICE)
    for name, spec in LOCK['files'].items():
        length, digest = spec['bytes'], spec['sha256']
        src = args.k_assets / name
        if src.stat().st_size != length:
            parser.error(f'{name}: wrong pinned asset size')
        data = src.read_bytes()
        if hashlib.sha256(data).hexdigest() != digest:
            parser.error(f'{name}: wrong pinned asset digest')
        (root / name).write_bytes(data)
    notice = args.k_assets / 'emscripten-notice.txt'
    if not 0 < notice.stat().st_size <= 1024 * 1024:
        parser.error('expected the original Emscripten notice, at most 1 MiB')
    shutil.copyfile(notice, root / notice.name)
    shutil.copyfile(FRONT / 'public/wasm/webvm-cli.js', root / 'webvm-cli.js')
    shutil.copyfile(HERE / 'k_ktye_batch.js', root / 'k_ktye_batch.js')
    free_before_install = shutil.disk_usage('/').free
    if free_before_install < MIN_FREE:
        parser.error('low disk: refusing to retain private build')
    (root / 'private-receipt.json').write_text(json.dumps({
        'notice': NOTICE, 'upstream_release_asset': 383569638,
        'upstream_revision': 'd1eaeffc287d3db3fa36a1f0641bc6989007d242',
        'upstream_source_sha256': '25ddbd6bb11ff9fb0d4440cf7aefd21b33bb89bbe8f5044d4adfb387cabd4daa',
        'toolchain': 'Emscripten 3.1.69', 'root_free_at_admission': free,
        'root_free_before_install': free_before_install,
        'files': {p.name: {'sha256': sha256(p), 'bytes': p.stat().st_size} for p in sorted(root.iterdir())},
    }, indent=2) + '\n')
    root.rename(site)
print(NOTICE)
