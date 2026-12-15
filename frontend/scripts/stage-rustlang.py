"""Stage the pinned Weblings browser-hosted Rust compiler and WASI std sysroot.

Set ATO_RUSTLANG_SOURCE_CACHE to reuse downloaded archives for an offline build.
Extraction requires zstd or Node 22.15+ (built-in Zstandard support).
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
URL = 'https://github.com/AngelOnFira/wasm-rustc/releases/download/artifacts-test-7/'
ASSETS = {
    'rustc-wasm.tar.zst': 'a96f6d53afff3c95d6387def27f6ddb53a02575679dc6c981d60797c32dcd022',
    'wasip1-sysroot.tar.zst': '4eedff7b0cd4330bfe226734b67751a97fac5572ac55392e93f9d3e4886a277d',
}
SYSROOT = 'rustc/sysroot-wasip1/'
LIBRARY = 'lib/rustlib/wasm32-wasip1/lib/'
NOTICE_DIR = FRONTEND / 'wasm' / 'rustlang' / 'licenses'


def digest(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def download(cache, name):
    cache.mkdir(parents=True, exist_ok=True)
    archive = cache / name
    if not archive.is_file() or digest(archive) != ASSETS[name]:
        with tempfile.TemporaryDirectory(dir=cache) as tmp:
            incoming = Path(tmp) / name
            subprocess.run(['curl', '--fail', '--location', '--silent', '--show-error',
                            '--proto', '=https', '--proto-redir', '=https', '--max-time', '180',
                            '--output', str(incoming), URL + name], check=True)
            if digest(incoming) != ASSETS[name]:
                raise RuntimeError(f'{name} checksum mismatch')
            incoming.replace(archive)
    return archive


def unpack_zstd(archive, target):
    zstd = shutil.which('zstd')
    if zstd:
        with target.open('wb') as out:
            subprocess.run([zstd, '-dc', str(archive)], stdout=out, check=True, timeout=120)
    else:
        subprocess.run(['node', '-e', """
const fs = require('node:fs');
const {createZstdDecompress} = require('node:zlib');
if (!createZstdDecompress) throw new Error('Rust staging needs zstd or Node 22.15+');
require('node:stream/promises').pipeline(fs.createReadStream(process.argv[1]),
  createZstdDecompress(), fs.createWriteStream(process.argv[2]))
  .catch(error => { console.error(error); process.exitCode = 1; });
""", str(archive), str(target)], check=True, timeout=120)


def pack_rustc(archive, out):
    entry = archive.getmember('rustc/rustc.wasm')
    if not entry.isfile():
        raise RuntimeError('Expected regular compiler WASM file')
    with archive.extractfile(entry) as stream:
        header = stream.read(8)
        if header != b'\0asm\x01\0\0\0':
            raise RuntimeError('Invalid rustc WASM header')
        out.write(header)
        shutil.copyfileobj(stream, out)


def pack_sysroot(archive, out):
    # Same indexed VFS format as the Clang port, with only target libraries.
    entries = {}
    for member in archive.getmembers():
        if not member.name.startswith(SYSROOT + LIBRARY) or member.isdir():
            continue
        name = member.name[len(SYSROOT):]
        if (not member.isfile() or name in entries or
                PurePosixPath(name).as_posix() != name or '..' in PurePosixPath(name).parts):
            raise RuntimeError(f'Unsupported sysroot entry {member.name}')
        entries[name] = member
    if (not any(name.startswith(LIBRARY + 'libstd-') and name.endswith('.rlib') for name in entries)
            or not {LIBRARY + 'self-contained/' + name for name in ('crt1-command.o', 'libc.a')} <= entries.keys()):
        raise RuntimeError('Incomplete Rust WASI sysroot')
    ordered = sorted(entries)
    index = json.dumps([('/sysroot/' + name, entries[name].size) for name in ordered],
                       separators=(',', ':')).encode('utf-8')
    out.write(struct.pack('<I', len(index)))
    out.write(index)
    for name in ordered:
        with archive.extractfile(entries[name]) as stream:
            shutil.copyfileobj(stream, out)


def stage(destination=None):
    destination = Path(destination or FRONTEND / 'public' / 'wasm' / 'assets' / 'rustlang').resolve()
    cache = Path(os.environ.get('ATO_RUSTLANG_SOURCE_CACHE', FRONTEND / '.next' / 'cache' / 'ato-rustlang'))
    destination.mkdir(parents=True, exist_ok=True)
    outputs = [('rustc-wasm.tar.zst', 'rustc.wasm.gz', pack_rustc),
               ('wasip1-sysroot.tar.zst', 'sysroot.pack.gz', pack_sysroot)]
    with tempfile.TemporaryDirectory(dir=destination) as tmp:
        work = Path(tmp)
        unpacked = work / 'archive.tar'
        for name, output, pack in outputs:
            unpack_zstd(download(cache, name), unpacked)
            with tarfile.open(unpacked, 'r:') as src, (work / output).open('wb') as raw:
                with gzip.GzipFile(filename='', fileobj=raw, mode='wb', mtime=0) as out:
                    pack(src, out)
            unpacked.unlink()
        for _, name, _ in outputs:
            path = work / name
            print(f'Staged rustlang/{name} ({path.stat().st_size} bytes, sha256:{digest(path)})')
            path.replace(destination / name)
        shutil.copytree(NOTICE_DIR, destination / 'licenses', dirs_exist_ok=True)
    return {'rust': {'worker': 'rustlang-wasi', 'options': True}}


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('destination', nargs='?', help='Override the asset directory')
    stage(parser.parse_args().destination)
