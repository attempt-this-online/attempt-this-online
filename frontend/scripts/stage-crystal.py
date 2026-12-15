#!/usr/bin/env python3
"""Stage Crystal 1.22 browser compiler assets with their source and notices."""
import argparse
import hashlib
import os
from pathlib import Path
import shutil
import subprocess
import tarfile
import tempfile

FRONTEND = Path(__file__).resolve().parents[1]
PORT = FRONTEND / "wasm/crystal"
ARCHIVES = {'package': ('https://registry.npmjs.org/@live-codes/crystal-wasm/-/crystal-wasm-0.4.0.tgz',
             'e725ce8f901ffa55f799f1bb0518096b5fca71680387a2ff9894067b126ed2e9'),
 'crystal': ('https://codeload.github.com/crystal-lang/crystal/tar.gz/refs/tags/1.22.0',
             '8ed6152d42666777b5019be02168c062b1d7270738613665aa31b7a92433c2a4'),
 'pcre2': ('https://codeload.github.com/PCRE2Project/pcre2/tar.gz/refs/tags/pcre2-10.42',
           'a8e52a9bd1bca8f51c5c24823adc2a99acb12288e289a6507090c1a4a4815010'),
 'wasi-libc': ('https://codeload.github.com/WebAssembly/wasi-libc/tar.gz/161b3195fc2558d2b1ba3eb9ffae3b2b47407623',
               '3bc20d349e6f9fbc4602fb29c80706a25b2875569c3320b11f7f4cf291903f9c')}


def stage(destination=None):
    out = Path(destination or FRONTEND / 'public/wasm/assets/crystal')
    cache = Path(os.environ.get('ATO_CRYSTAL_CACHE', FRONTEND / '.next/cache/ato-crystal'))
    cache.mkdir(parents=True, exist_ok=True)
    out.mkdir(parents=True, exist_ok=True)
    (out / 'sources').mkdir(exist_ok=True)
    for key, (url, digest) in ARCHIVES.items():
        name = key + '.tgz'
        path = cache / name
        def valid(file):
            return file.is_file() and hashlib.sha256(file.read_bytes()).hexdigest() == digest
        if not valid(path):
            with tempfile.TemporaryDirectory(dir=cache) as tmp:
                download = Path(tmp) / name
                subprocess.run(['curl', '-fsSL', '--proto', '=https', '--proto-redir', '=https',
                                '--max-time', '180', '-o', download, url], check=True)
                if not valid(download):
                    raise RuntimeError(f'{key}: checksum mismatch')
                download.replace(path)
        if key != 'package':
            shutil.copyfile(path, out / 'sources' / name)
            continue
        with tarfile.open(path) as tar:
            for m in tar.getmembers():
                if not m.isfile():
                    continue
                if m.name.startswith('package/assets/crystal/'):
                    dest = out / m.name.removeprefix('package/assets/crystal/')
                elif m.name in ('package/LICENSE', 'package/THIRD-PARTY-NOTICES.md',
                                'package/README.md', 'package/docs/ASSETS.md', 'package/src/asset-receipts.js'):
                    dest = out / 'upstream' / Path(m.name).name
                else:
                    continue
                dest.parent.mkdir(parents=True, exist_ok=True)
                with dest.open('wb') as f:
                    shutil.copyfileobj(tar.extractfile(m), f)
    shutil.copytree(PORT / 'upstream', out / 'upstream', dirs_exist_ok=True)
    shutil.copytree(PORT / 'notices', out / 'notices', dirs_exist_ok=True)
    shutil.copyfile(PORT / 'README.md', out / 'README.md')
    return {'crystal': {'worker': 'crystal-wasi', 'options': True}}


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('destination', nargs='?')
    stage(parser.parse_args().destination)
