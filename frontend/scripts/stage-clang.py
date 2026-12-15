"""Stage pinned browser-hosted Clang 22.1.8 and wasm-ld for the ATO clang ID.

Set ATO_CLANG_SOURCE_CACHE to reuse the npm archive for an offline build.
"""
import argparse
import gzip
import hashlib
import json
import os
import shutil
import struct
import subprocess
import tarfile
import tempfile
from pathlib import Path, PurePosixPath

FRONTEND = Path(__file__).resolve().parents[1]
ARCHIVE = 'clang-wasm-0.3.0.tgz'
URL = f'https://registry.npmjs.org/@live-codes/clang-wasm/-/{ARCHIVE}'
ARCHIVE_SHA = 'a6f2d6b79dd938c52f12b8daa2a08f71494445eba24accdcc2e06d2bd49e0ec3'
UPSTREAM_BIN = 'package/assets/bin/'
ASSETS = {
    'clang.wasm.gz': 'b1174438d9a67b7ff11e623541b9a0572c024a9e798084b9b021dd9da2da0874',
    'lld.wasm.gz': 'f842a9b5df3c6d326f0260bfd313c11c2e22bc8b8ae0387deede9a4af55779cd',
    'sysroot.tar.gz': '195e8083bace1baf86014f134a210db354cd77825988eaac7d262161cf496c4f',
}
LINK_INPUTS = {
    'lib/wasm32-wasi/crt1.o', 'lib/wasm32-wasi/libc.a',
    'lib/wasm32-wasi/libm.a',
    'lib/clang/22/lib/wasi/libclang_rt.builtins-wasm32.a',
}


def digest(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def download(cache):
    cache.mkdir(parents=True, exist_ok=True)
    archive = cache / ARCHIVE
    if not archive.is_file() or digest(archive) != ARCHIVE_SHA:
        with tempfile.TemporaryDirectory(dir=cache) as tmp:
            incoming = Path(tmp) / ARCHIVE
            subprocess.run(['curl', '--fail', '--location', '--silent', '--show-error',
                            '--proto', '=https', '--proto-redir', '=https', '--max-time', '180',
                            '--output', str(incoming), URL], check=True)
            if digest(incoming) != ARCHIVE_SHA:
                raise RuntimeError(f'{ARCHIVE} checksum mismatch')
            incoming.replace(archive)
    return archive


def pack_sysroot(archive, work):
    # Deterministic VFS pack: little-endian uint32 index size, UTF-8 JSON
    # [absolute pathname, byte size] rows, then file data in row order.
    # No symlinks, writable host directories or scratch filesystem at runtime.
    with tarfile.open(archive, 'r:gz') as source:
        names = {}
        for entry in source.getmembers():
            name = PurePosixPath(entry.name)
            text = name.as_posix()
            if not (text in LINK_INPUTS or text.startswith((
                'include/wasm32-wasi/', 'lib/clang/22/include/',
            ))):
                continue
            if entry.isdir():
                continue
            if not entry.isfile() or name.is_absolute() or '..' in name.parts or text in names:
                raise RuntimeError(f'Unsupported sysroot entry {entry.name}')
            names[text] = entry
        if not LINK_INPUTS.issubset(names) or 'include/wasm32-wasi/stdio.h' not in names:
            raise RuntimeError('Incomplete WASI C sysroot')
        rows = [('/' + name, names[name].size) for name in sorted(names)]
        index = json.dumps(rows, separators=(',', ':')).encode('utf-8')
        with (work / 'sysroot.pack.gz').open('wb') as raw:
            with gzip.GzipFile(filename='', fileobj=raw, mode='wb', mtime=0) as out:
                out.write(struct.pack('<I', len(index)))
                out.write(index)
                for name, _ in rows:
                    with source.extractfile(names[name[1:]]) as file:
                        shutil.copyfileobj(file, out)


def stage(destination=None):
    destination = Path(destination or FRONTEND / 'public' / 'wasm' / 'assets' / 'clang').resolve()
    cache = Path(os.environ.get('ATO_CLANG_SOURCE_CACHE', FRONTEND / '.next' / 'cache' / 'ato-clang'))
    archive = download(cache)
    destination.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=destination) as tmp:
        work = Path(tmp)
        with tarfile.open(archive, 'r:gz') as source:
            for name, sha256 in ASSETS.items():
                asset = work / name
                with source.extractfile(UPSTREAM_BIN + name) as inp, asset.open('wb') as out:
                    shutil.copyfileobj(inp, out)
                if digest(asset) != sha256:
                    raise RuntimeError(f'{name} checksum mismatch')
        pack_sysroot(work / 'sysroot.tar.gz', work)
        shutil.copyfile(FRONTEND / 'wasm' / 'clang' / 'LICENSES.txt', work / 'LICENSES.txt')
        for name in ('clang.wasm.gz', 'lld.wasm.gz', 'sysroot.pack.gz', 'LICENSES.txt'):
            asset = work / name
            print(f'Staged clang/{name} ({asset.stat().st_size} bytes, sha256:{digest(asset)})')
            asset.replace(destination / name)
    return {'clang': {'worker': 'clang-wasi', 'options': True}}


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('destination', nargs='?', help='Override the asset directory')
    stage(parser.parse_args().destination)
