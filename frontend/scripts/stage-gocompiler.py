"""Build the pinned upstream Go compiler, linker and standard library for WASI.

Usage: python3 frontend/scripts/stage-gocompiler.py [destination]
Linux x86_64/aarch64 build host. Requires curl and Python 3.12+.
ATO_GOCOMPILER_SOURCE_CACHE can point to an offline cache of release tarballs.
"""
import argparse
import gzip
import hashlib
import json
import os
import platform
import shutil
import struct
import subprocess
import tarfile
import tempfile
from pathlib import Path


FRONTEND = Path(__file__).resolve().parents[1]
VERSION = 'go1.27.4'
# Published by https://go.dev/dl/?mode=json&include=all
DISTRIBUTIONS = {
    'x86_64': ('amd64', '7226736c2339719cda28fbf3a54d71aa63bcefe376e98cef00034268dab24840'),
    'aarch64': ('arm64', '3392582988a273a87ab5043ee1b2c9c17a2c3c00580bf9326c47a2e0aaaeac92'),
}


def digest(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def toolchain(cache):
    if platform.system() != 'Linux' or platform.machine() not in DISTRIBUTIONS:
        raise RuntimeError('The Go browser stage requires a Linux amd64 or arm64 build host')
    arch, sha256 = DISTRIBUTIONS[platform.machine()]
    archive = cache / f'{VERSION}.linux-{arch}.tar.gz'
    if not archive.is_file() or digest(archive) != sha256:
        cache.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(dir=cache) as incoming:
            downloaded = Path(incoming) / archive.name
            subprocess.run(['curl', '--fail', '--location', '--silent', '--show-error',
                            '--proto', '=https', '--proto-redir', '=https', '--max-time', '180',
                            '--output', str(downloaded), f'https://go.dev/dl/{archive.name}'], check=True)
            if digest(downloaded) != sha256:
                raise RuntimeError(f'{archive.name} checksum mismatch')
            downloaded.replace(archive)
    return archive


def compressed(path):
    return gzip.GzipFile(filename='', mode='wb', fileobj=path, compresslevel=6, mtime=0)


def stage(destination=None):
    destination = Path(destination or FRONTEND / 'public' / 'wasm' / 'assets' / 'gocompiler').resolve()
    cache = Path(os.environ.get('ATO_GOCOMPILER_SOURCE_CACHE', FRONTEND / '.next' / 'cache' / 'ato-gocompiler'))
    archive = toolchain(cache)
    destination.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=destination) as temp:
        work = Path(temp)
        with tarfile.open(archive, 'r:gz') as release:
            release.extractall(work, filter='data')
        root = work / 'go'
        go = root / 'bin' / 'go'
        env = {
            'PATH': os.defpath, 'HOME': str(work), 'GOROOT': str(root),
            'GOCACHE': str(work / 'cache'), 'GOENV': 'off', 'GOTOOLCHAIN': 'local',
            'GOPROXY': 'off', 'GOSUMDB': 'off', 'GOWORK': 'off', 'GOMAXPROCS': '4',
            'GOOS': 'wasip1', 'GOARCH': 'wasm', 'CGO_ENABLED': '0',
        }

        def run(*args, **kwargs):
            return subprocess.run([go, *args], env=env, cwd=work, check=True, **kwargs)

        artifacts = []
        for name in ('compile', 'link'):
            binary = work / f'{name}.wasm'
            run('build', '-trimpath', '-ldflags=-s -w -buildid=', '-o', binary, f'cmd/{name}')
            asset = work / f'{name}.wasm.gz'
            with binary.open('rb') as source, asset.open('wb') as target, compressed(target) as packed:
                shutil.copyfileobj(source, packed)
            artifacts.append(asset)

        # Use the same native release to cross-compile target archives. unsafe
        # and similar compiler intrinsics have no export archive; omit them.
        rows = run('list', '-trimpath', '-export', '-f', '{{if .Export}}{{.ImportPath}}\t{{.Export}}{{end}}',
                   'std', text=True, stdout=subprocess.PIPE).stdout
        archives = sorted((name, Path(path)) for name, path in (row.split('\t', 1)
                          for row in rows.splitlines() if row))
        if not {'runtime', 'fmt'} <= {name for name, _ in archives}:
            raise RuntimeError('Missing required target Go archives')
        header = json.dumps([(name, path.stat().st_size) for name, path in archives],
                            separators=(',', ':')).encode('utf-8')
        asset = work / 'stdlib.pack.gz'
        with asset.open('wb') as target, compressed(target) as packed:
            packed.write(struct.pack('<I', len(header)))
            packed.write(header)
            for _, archive_path in archives:
                with archive_path.open('rb') as source:
                    shutil.copyfileobj(source, packed)
        artifacts.append(asset)
        notices = destination / 'notices'
        notices.mkdir(exist_ok=True)
        for notice in ('LICENSE', 'PATENTS'):
            shutil.copyfile(root / notice, notices / f'go-{notice}.txt')
        # Preserve separately licensed code distributed under src/vendor and
        # dependency notices elsewhere in the source tree (e.g. time/tzdata).
        for path in sorted((root / 'src').rglob('*')):
            if path.name.startswith(('LICENSE', 'COPYING', 'PATENTS', 'NOTICE')) and path.is_file():
                target = notices / path.relative_to(root)
                target.parent.mkdir(parents=True, exist_ok=True)
                shutil.copyfile(path, target)
        for asset in artifacts:
            print(f'Staged {asset.name} ({asset.stat().st_size} bytes, sha256:{digest(asset)})')
            asset.replace(destination / asset.name)
    return {'go': {'worker': 'gocompiler', 'options': True}}


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('destination', nargs='?', help='Override the asset directory')
    stage(parser.parse_args().destination)
