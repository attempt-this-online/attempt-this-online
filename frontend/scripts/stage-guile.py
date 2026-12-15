"""Build and stage a browser CLI from pinned GNU Guile sources."""

import argparse
import hashlib
import json
import os
import shutil
import subprocess
import tempfile
from pathlib import Path


FRONTEND = Path(__file__).resolve().parents[1]
SUPPORT = FRONTEND / 'wasm' / 'guile'
ASSETS = ('guile-runtime.js', 'guile-runtime.wasm', 'guile-runtime.data', 'licenses', 'sources')


def digest(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def fetch(cache, name, url, sha256):
    cache.mkdir(parents=True, exist_ok=True)
    path = cache / name
    if path.is_file() and digest(path) == sha256:
        return path
    with tempfile.TemporaryDirectory(dir=cache) as tmp:
        incoming = Path(tmp) / name
        subprocess.run(['curl', '--fail', '--location', '--silent', '--show-error',
                        '--proto', '=https', '--proto-redir', '=https', '--max-time', '180',
                        '--output', str(incoming), url], check=True)
        if digest(incoming) != sha256:
            raise RuntimeError(f'{name} checksum mismatch')
        incoming.replace(path)
    return path


def stage(destination=None):
    destination = Path(destination or FRONTEND / 'public' / 'wasm' / 'assets' / 'guile').resolve()
    destination.mkdir(parents=True, exist_ok=True)
    cache = Path(os.environ.get('ATO_GUILE_CACHE', FRONTEND / '.next' / 'cache' / 'ato-guile')).resolve()
    sources = json.loads((SUPPORT / 'sources.json').read_text(encoding='utf-8'))
    for name, spec in sources.items():
        fetch(cache, name, **spec)
    with tempfile.TemporaryDirectory(dir=destination.parent) as tmp:
        output = Path(tmp) / 'assets'
        subprocess.run(['bash', str(SUPPORT / 'build.sh'), str(cache), tmp, str(output)], check=True)
        for name in ASSETS:
            existing = destination / name
            if existing.is_dir():
                shutil.rmtree(existing)
            (output / name).replace(existing)
    return {'guile': {'worker': 'guile', 'options': True}}


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('destination', nargs='?', help='Override the asset directory')
    stage(parser.parse_args().destination)
