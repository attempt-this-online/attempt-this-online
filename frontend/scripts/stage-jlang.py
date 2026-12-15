"""Build J 9.6.2 jconsole for the browser with Emscripten 3.1.69.

Usage: python3 frontend/scripts/stage-jlang.py [destination]
ATO_JLANG_SOURCE_CACHE selects a directory of verified source archives.
ATO_JLANG_JOBS sets the worker count for the two native builds (default 4).
"""

import argparse
import hashlib
import os
import re
import shutil
import subprocess
import tarfile
import tempfile
from pathlib import Path


FRONTEND = Path(__file__).resolve().parents[1]
SUPPORT = FRONTEND / 'wasm' / 'jlang'
J_REV = '18c688382de05f440bac24a828a9fec54dfe7547'  # J 9.6.2
GMP_VERSION = '6.3.0'
J_SOURCE = (
    f'jsource-{J_REV}.tar.gz',
    f'https://codeload.github.com/jsoftware/jsource/tar.gz/{J_REV}',
    '6c4d05dd6eebde50eb1129a5b07b9dd43832fcc7d7d75f0301ba320fde53afa3',
)
GMP_SOURCE = (
    f'gmp-{GMP_VERSION}.tar.xz',
    f'https://ftp.gnu.org/gnu/gmp/gmp-{GMP_VERSION}.tar.xz',
    'a3c2b80201b89e68616f4ad30bc66aee4927c3ce50e33929ca819d5c43538898',
)


def digest(path):
    with path.open('rb') as data:
        return hashlib.file_digest(data, 'sha256').hexdigest()


def fetch(spec, cache):
    name, url, sha256 = spec
    cached = cache / name
    if cached.is_file() and digest(cached) == sha256:
        return cached
    with tempfile.TemporaryDirectory(dir=cache) as temp:
        incoming = Path(temp) / name
        subprocess.run(['curl', '--fail', '--location', '--silent', '--show-error',
                        '--proto', '=https', '--proto-redir', '=https', '--retry', '2',
                        '--max-time', '90', '--output', str(incoming), url], check=True)
        if digest(incoming) != sha256:
            raise RuntimeError(f'Checksum mismatch: {url}')
        incoming.replace(cached)
    return cached


def unpack(archive, work):
    with tarfile.open(archive, 'r:*') as data:
        data.extractall(work, filter='data')


def stage(destination=None):
    destination = Path(destination or FRONTEND / 'public/wasm/assets/jlang').resolve()
    compiler = os.environ.get('EMCC', 'emcc')
    version = subprocess.run([compiler, '--version'], check=True, capture_output=True, text=True).stdout
    if not re.search(r'\b3\.1\.69\b', version.splitlines()[0]):
        raise RuntimeError(f'Expected Emscripten 3.1.69, got: {version}')
    jobs = int(os.environ.get('ATO_JLANG_JOBS', '4'))
    if jobs < 1:
        raise ValueError('ATO_JLANG_JOBS must be positive')
    cache = Path(os.environ.get('ATO_JLANG_SOURCE_CACHE', FRONTEND / '.next/cache/ato-jlang')).resolve()
    cache.mkdir(parents=True, exist_ok=True)
    j_archive = fetch(J_SOURCE, cache)
    gmp_archive = fetch(GMP_SOURCE, cache)
    destination.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=destination) as temp:
        work = Path(temp)
        unpack(j_archive, work)
        unpack(gmp_archive, work)
        j = work / f'jsource-{J_REV}'
        gmp = work / f'gmp-{GMP_VERSION}'
        env = os.environ | {'CC': compiler, 'MAKEFLAGS': f'-j{jobs}'}
        subprocess.run(['emconfigure', './configure', '--host=wasm32-unknown-emscripten',
                        '--disable-assembly', '--disable-shared', '--enable-static', '--disable-cxx'],
                       cwd=gmp, env=env, check=True)
        subprocess.run(['make', '-s'], cwd=gmp, env=env, check=True)

        # Link source-built GMP, never the precompiled binary in the J archive.
        prefix = j / 'ato-gmp'
        prefix.mkdir()
        shutil.copyfile(gmp / 'gmp.h', prefix / 'gmp.h')
        shutil.copyfile(gmp / '.libs/libgmp.a', prefix / 'libgmp.a')
        with (SUPPORT / 'worker.patch').open('rb') as patch:
            subprocess.run(['patch', '-p1'], stdin=patch, cwd=j, check=True)
        # Mount only scripts and data; no upstream ELF, DLL, or exe is shipped in the runtime FS.
        library = j / 'jlibrary'
        for path in sorted(library.rglob('*')):
            if path.is_file() and path.suffix in {'.ijs', '.txt', '.cfg'}:
                output = j / 'ato-jlibrary' / path.relative_to(library)
                output.parent.mkdir(parents=True, exist_ok=True)
                shutil.copyfile(path, output)
        subprocess.run(['sh', './build_jamalgam.sh'], cwd=j / 'make2',
                       env=env | {'USE_WASM': '1', 'USE_GMP_H': '0', 'USE_LINENOISE': '0'}, check=True)

        publish = work / 'publish'
        publish.mkdir()
        notices = {
            'j-license.txt': j / 'license.txt',
            'gpl-3.txt': gmp / 'COPYINGv3',
            'lgpl-3.txt': gmp / 'COPYING.LESSERv3',
            'gpl-2.txt': gmp / 'COPYINGv2',
            'base64-license.txt': j / 'base64/LICENSE',
            'openssl-license.txt': j / 'jsrc/openssl/sha/open_software_license.txt',
            'sleef-license.txt': SUPPORT / 'sleef-license.txt',
            'emscripten-license.txt': SUPPORT / 'emscripten-license.txt',
            'README.txt': SUPPORT / 'README.md',
        }
        for name, path in notices.items():
            shutil.copyfile(path, publish / name)
        for path in (j_archive, gmp_archive):
            output = publish / 'source/distfiles' / path.name
            output.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(path, output)
        for path in [Path(__file__).resolve(), SUPPORT / 'worker.patch', SUPPORT / 'README.md',
                     SUPPORT / 'sleef-license.txt', SUPPORT / 'emscripten-license.txt',
                     FRONTEND / 'public/wasm/jlang.js']:
            output = publish / 'source/frontend' / path.relative_to(FRONTEND)
            output.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(path, output)
        for name in ('jamalgam.js', 'jamalgam.wasm'):
            binary = j / 'bin/wasm/j32' / name
            print(f'Staged {name} ({binary.stat().st_size} bytes, sha256:{digest(binary)})')
            binary.replace(publish / name)
        for path in sorted(publish.rglob('*')):
            if path.is_file():
                output = destination / path.relative_to(publish)
                output.parent.mkdir(parents=True, exist_ok=True)
                path.replace(output)
    return {'j': {'worker': 'jlang', 'options': True}}


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('destination', nargs='?', help='Override the asset directory')
    stage(parser.parse_args().destination)
