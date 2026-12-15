"""Build the browser Nim 2.2.6 C compiler frontend with Emscripten 3.1.69.

The runtime also needs the sibling assets/clang/ built by stage-clang.py.
ATO_NIM_SOURCE_CACHE can hold the verified archives for an offline build.
"""
import argparse
import gzip
import hashlib
import json
import os
import re
import shutil
import struct
import subprocess
import tarfile
import tempfile
from pathlib import Path


FRONTEND = Path(__file__).resolve().parents[1]
VERSION = 'nim-2.2.6'
SOURCES = {
    f'{VERSION}.tar.xz': '657b0e3d5def788148d2a87fa6123fa755b2d92cad31ef60fd261e451785528b',
    f'{VERSION}-linux_x64.tar.xz': '38b8407f87d78bd207390051e4c76f38a45d0a26983cb262017c899b56ad8d06',
}
ASSETS = ('nim.js', 'nim.wasm', 'stdlib.pack.gz', 'Nim-LICENSE.txt', 'Emscripten-LICENSE.txt')


def digest(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def unpack(name, cache, directory):
    archive = cache / name
    if not archive.is_file() or digest(archive) != SOURCES[name]:
        with tempfile.TemporaryDirectory(dir=cache) as tmp:
            incoming = Path(tmp) / name
            subprocess.run(['curl', '--fail', '--location', '--silent', '--show-error',
                            '--proto', '=https', '--proto-redir', '=https', '--max-time', '180',
                            '--output', str(incoming), f'https://nim-lang.org/download/{name}'], check=True)
            if digest(incoming) != SOURCES[name]:
                raise RuntimeError(f'{name} checksum mismatch')
            incoming.replace(archive)
    directory.mkdir()
    with tarfile.open(archive, 'r:xz') as source:
        if name.endswith('-linux_x64.tar.xz'):
            # Keep only the native compiler and the library it needs to bootstrap.
            entries = (entry for entry in source if entry.name == f'{VERSION}/bin/nim'
                       or entry.name.startswith((f'{VERSION}/lib/', f'{VERSION}/config/')))
        else:
            prefixes = tuple(f'{VERSION}/{p}/' for p in ('compiler', 'lib', 'config', 'dist', 'doc'))
            entries = (entry for entry in source if entry.name == f'{VERSION}/copying.txt'
                       or entry.name.startswith(prefixes))
        source.extractall(directory, members=entries, filter='data')
    return directory / VERSION


def pack_stdlib(lib, asset):
    # Same deterministic format as stage-clang.py: little-endian uint32
    # JSON index size, [pathname, size] rows, then concatenated file contents.
    paths = sorted(path for path in lib.rglob('*') if path.is_file() and not path.is_symlink())
    index = json.dumps([(f'/nim/lib/{path.relative_to(lib).as_posix()}', path.stat().st_size)
                        for path in paths], separators=(',', ':')).encode()
    with asset.open('wb') as raw:
        with gzip.GzipFile(filename='', fileobj=raw, mode='wb', mtime=0) as out:
            out.write(struct.pack('<I', len(index)))
            out.write(index)
            for path in paths:
                with path.open('rb') as source:
                    shutil.copyfileobj(source, out)


def stage(destination=None):
    destination = Path(destination or FRONTEND / 'public' / 'wasm' / 'assets' / 'nim').resolve()
    compiler = os.environ.get('EMCC', 'emcc')
    version = subprocess.run([compiler, '--version'], check=True, capture_output=True, text=True).stdout
    if not re.search(r'\b3\.1\.69\b', version.splitlines()[0]):
        raise RuntimeError(f'Expected Emscripten 3.1.69, got: {version}')
    cache = Path(os.environ.get('ATO_NIM_SOURCE_CACHE', FRONTEND / '.next' / 'cache' / 'ato-nim'))
    cache.mkdir(parents=True, exist_ok=True)
    destination.mkdir(parents=True, exist_ok=True)
    support = FRONTEND / 'wasm' / 'nim'
    with tempfile.TemporaryDirectory(prefix='ato-build-', dir=destination) as tmp:
        work = Path(tmp)
        source = unpack(f'{VERSION}.tar.xz', cache, work / 'source')
        bootstrap = unpack(f'{VERSION}-linux_x64.tar.xz', cache, work / 'bootstrap') / 'bin' / 'nim'
        with (support / 'wasm-main.patch').open('rb') as patch:
            subprocess.run(['patch', '-p1'], stdin=patch, cwd=source, check=True)
        subprocess.run([compiler, '-O2', '-c', str(support / 'process-stub.c'),
                        '-o', str(work / 'process-stub.o')], check=True)
        jobs = max(1, min(4, os.cpu_count() or 1))
        subprocess.run([
            str(bootstrap), 'c', '-d:release', '--mm:orc', '--threads:off', '--os:linux',
            '--cpu:wasm32', '--cc:clang', f'--clang.exe:{compiler}', f'--clang.linkerexe:{compiler}',
            f'--parallelBuild:{jobs}', f'--nimcache:{work / "cache"}', f'--out:{work / "nim.js"}',
            '--passC:-Wno-error=implicit-function-declaration',
            f'--passL:{work / "process-stub.o"}',
            *(f'--passL:{flag}' for flag in [
                '-O2', '-sENVIRONMENT=worker', '-sMODULARIZE=1', '-sEXPORT_NAME=createAtoNim',
                '-sDYNAMIC_EXECUTION=0', '-sEXIT_RUNTIME=1', '-sALLOW_MEMORY_GROWTH=1',
                '-sMAXIMUM_MEMORY=268435456', '-sSTACK_SIZE=4194304', '-sSTACK_OVERFLOW_CHECK=2',
                '-sEXPORTED_RUNTIME_METHODS=FS,callMain',
                '-sINCOMING_MODULE_JS_API=locateFile,noInitialRun,noFSInit,onExit,thisProgram',
                '-sFORCE_FILESYSTEM=1',
            ]), 'compiler/nim.nim',
        ], cwd=source, check=True)
        pack_stdlib(source / 'lib', work / 'stdlib.pack.gz')
        shutil.copyfile(source / 'copying.txt', work / 'Nim-LICENSE.txt')
        shutil.copyfile(support / 'Emscripten-LICENSE.txt', work / 'Emscripten-LICENSE.txt')
        for name in ASSETS:
            asset = work / name
            print(f'Staged nim/{name} ({asset.stat().st_size} bytes, sha256:{digest(asset)})')
            asset.replace(destination / name)
    return {'nim': {'worker': 'nim-wasi', 'options': True}}


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('destination', nargs='?', help='Override the asset directory')
    stage(parser.parse_args().destination)
