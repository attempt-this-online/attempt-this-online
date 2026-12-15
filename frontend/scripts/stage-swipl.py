"""Stage the pinned upstream SWI-Prolog WebAssembly build for ATO."""
import argparse
import hashlib
import json
import os
import shutil
import subprocess
import sys
import tarfile
import tempfile
from pathlib import Path


FRONTEND = Path(__file__).resolve().parents[1]
SUPPORT = FRONTEND / 'wasm' / 'swipl'
VERSION = '8.3.1'
SHA256 = 'f1e05211bd12049fcb49d95b233ab6f5060129b15f35218b14226a1eb69d4337'
URL = f'https://registry.npmjs.org/swipl-wasm/-/swipl-wasm-{VERSION}.tgz'
ASSETS = ('swipl-web.js', 'swipl-web.wasm', 'swipl-web.data')


def digest(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def fetch(cache, name, url, sha256):
    cache.mkdir(parents=True, exist_ok=True)
    path = cache / name
    if path.is_file() and digest(path) == sha256:
        return path
    with tempfile.TemporaryDirectory(dir=cache) as temp:
        incoming = Path(temp) / name
        subprocess.run(['curl', '--fail', '--location', '--silent', '--show-error',
                        '--proto', '=https', '--proto-redir', '=https', '--max-time', '60',
                        '--output', str(incoming), url], check=True)
        if digest(incoming) != sha256:
            raise RuntimeError(f'{path.name} checksum mismatch')
        incoming.replace(path)
    return path


def stage(destination=None):
    destination = Path(destination or FRONTEND / 'public' / 'wasm' / 'assets' / 'swipl').resolve()
    destination.mkdir(parents=True, exist_ok=True)
    cache = Path(os.environ.get('ATO_SWIPL_CACHE', FRONTEND / '.next' / 'cache' / 'ato-swipl'))
    runtime = fetch(cache, f'swipl-wasm-{VERSION}.tgz', URL, SHA256)
    with tarfile.open(runtime, 'r:gz') as archive, tempfile.TemporaryDirectory(dir=destination) as temp:
        work = Path(temp)
        for name in ASSETS:
            with archive.extractfile(f'package/dist/swipl/{name}') as stream:
                contents = stream.read()
            (work / name).write_bytes(contents)
        glue = work / 'swipl-web.js'
        subprocess.run([sys.executable, str(SUPPORT / 'adapt-glue.py'), str(glue), str(glue)], check=True)
        with archive.extractfile('package/LICENSE.txt') as license_text:
            (work / 'swipl-wasm-LICENSE.txt').write_bytes(license_text.read())
        for notice in sorted((SUPPORT / 'licenses').glob('*.txt')):
            (work / notice.name).write_bytes(notice.read_bytes())
        sources = json.loads((SUPPORT / 'sources.json').read_text(encoding='utf-8'))
        (work / 'sources').mkdir()
        for name, spec in sources.items():
            shutil.copyfile(fetch(cache, name, **spec), work / 'sources' / name)
        for name in ('sources.json', 'rebuild.sh', 'adapt-glue.py', 'README.md'):
            shutil.copyfile(SUPPORT / name, work / 'sources' / name)
        for asset in sorted(work.rglob('*')):
            if not asset.is_file():
                continue
            relative = asset.relative_to(work)
            target = destination / relative
            target.parent.mkdir(parents=True, exist_ok=True)
            print(f'Staged {relative} ({asset.stat().st_size} bytes, sha256:{digest(asset)})')
            asset.replace(target)
    return {'prolog_swi': {'worker': 'swipl', 'options': True}}


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('destination', nargs='?', help='Override the asset directory')
    stage(parser.parse_args().destination)
