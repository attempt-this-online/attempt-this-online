"""Stage the pinned ATO RpAheui fork's shared interpreter source for Pyodide."""

import argparse
import hashlib
import os
import subprocess
import tarfile
import tempfile
from pathlib import Path


FRONTEND = Path(__file__).resolve().parents[1]
SUPPORT = FRONTEND / 'wasm' / 'aheui'
REV = '66f153d454af2b2d21464b87fa67f953ab57f5ec'
SHA256 = '253ea4b79d51a700f3207cd403d69573ec30afe68ec8c600c118c615f35cb6b5'
SOURCES = (
    'LICENSE', 'aheui/__init__.py', 'aheui/_argparse.py', 'aheui/_compat.py',
    'aheui/aheui.py', 'aheui/compile.py', 'aheui/const.py', 'aheui/version.py',
    'aheui/int/__init__.py', 'aheui/int/smallint.py',
)


def digest(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def fetch(cache):
    cache.mkdir(parents=True, exist_ok=True)
    archive = cache / f'rpaheui-{REV}.tar.gz'
    if archive.is_file() and digest(archive) == SHA256:
        return archive
    with tempfile.TemporaryDirectory(dir=cache) as temp:
        incoming = Path(temp) / archive.name
        subprocess.run([
            'curl', '--fail', '--location', '--silent', '--show-error',
            '--proto', '=https', '--proto-redir', '=https', '--max-time', '60',
            '--output', str(incoming),
            f'https://codeload.github.com/Bubbler-4/rpaheui/tar.gz/{REV}',
        ], check=True)
        if digest(incoming) != SHA256:
            raise RuntimeError('RpAheui archive checksum mismatch')
        incoming.replace(archive)
    return archive


def stage(destination=None):
    destination = Path(destination or FRONTEND / 'public' / 'wasm' / 'assets' / 'aheui')
    destination.mkdir(parents=True, exist_ok=True)
    cache = Path(os.environ.get('ATO_AHEUI_SOURCE_CACHE', FRONTEND / '.next' / 'cache' / 'ato-aheui'))
    with tempfile.TemporaryDirectory(dir=destination) as temp:
        work = Path(temp)
        # Do not extract the x86-64 binary or unrelated files into the bundle.
        with tarfile.open(fetch(cache), 'r:*') as archive:
            for name in SOURCES:
                path = work / name
                path.parent.mkdir(parents=True, exist_ok=True)
                with archive.extractfile(f'rpaheui-{REV}/{name}') as source:
                    path.write_bytes(source.read())
        subprocess.run(['patch', '--batch', '--forward', '--fuzz=0', '-p1',
                        '-i', str(SUPPORT / 'browser.patch')], cwd=work, check=True)
        source_tar = work / 'rpaheui.tar'
        with tarfile.open(source_tar, 'w') as archive:
            for name in SOURCES:
                path = work / name
                info = tarfile.TarInfo(name)
                info.size = path.stat().st_size
                with path.open('rb') as stream:
                    archive.addfile(info, stream)
        for path, name in [(source_tar, 'rpaheui.tar'), (work / 'LICENSE', 'rpaheui-license.txt')]:
            print(f'Staged {name} ({path.stat().st_size} bytes, sha256:{digest(path)})')
            path.replace(destination / name)
    return {'aheui_rpaheui': {'worker': 'aheui', 'options': True}}


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('destination', nargs='?', help='Override the asset directory')
    stage(parser.parse_args().destination)
