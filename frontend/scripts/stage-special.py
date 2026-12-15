"""Build and stage the exact Picat 3.6#8 VM as a local WebAssembly runtime."""
import argparse
import hashlib
import os
import re
import shutil
import subprocess
import tarfile
import tempfile
from pathlib import Path


SCRIPT = Path(__file__).resolve()
SOURCE_BUNDLE = (SCRIPT.parent / 'picat-wasm.patch').is_file()
FRONTEND = SCRIPT.parents[1]
SUPPORT = SCRIPT.parent if SOURCE_BUNDLE else FRONTEND / 'wasm' / 'special'
LICENSES = SUPPORT.parent / 'licenses' if SOURCE_BUNDLE else SUPPORT / 'licenses'
DEFAULT_DESTINATION = (SUPPORT.parent / 'rebuilt') if SOURCE_BUNDLE else (FRONTEND / 'public' / 'wasm' / 'assets' / 'special')
ARCHIVE = 'picat368_src.tar.gz'
URL = f'https://picat-lang.org/download/{ARCHIVE}'
SHA256 = '789c45e5ab6f26addf84596d7100864cffec81499fb1f0a8854826df1d94d67d'
EMSCRIPTEN = '3.1.69'


def digest(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def fetch(cache):
    bundled = SUPPORT / ARCHIVE
    if SOURCE_BUNDLE and bundled.is_file() and digest(bundled) == SHA256:
        return bundled
    cache.mkdir(parents=True, exist_ok=True)
    source = cache / ARCHIVE
    if source.is_file() and digest(source) == SHA256:
        return source
    with tempfile.TemporaryDirectory(dir=cache) as temp:
        incoming = Path(temp) / ARCHIVE
        subprocess.run(['curl', '--fail', '--location', '--silent', '--show-error',
                        '--proto', '=https', '--proto-redir', '=https', '--max-time', '90',
                        '--output', str(incoming), URL], check=True)
        if digest(incoming) != SHA256:
            raise RuntimeError(f'{ARCHIVE} checksum mismatch')
        incoming.replace(source)
    return source


def stage(destination=None):
    destination = Path(destination or DEFAULT_DESTINATION).resolve()
    cache = Path(os.environ.get('ATO_SPECIAL_CACHE', FRONTEND / '.next' / 'cache' / 'ato-special'))
    source = fetch(cache)
    compiler = subprocess.check_output(['emcc', '--version'], text=True).splitlines()[0]
    if not re.search(rf'\b{re.escape(EMSCRIPTEN)}\b', compiler):
        raise RuntimeError(f'Picat requires Emscripten {EMSCRIPTEN}: found {compiler}')
    destination.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=destination) as temp:
        work = Path(temp)
        with tarfile.open(source, 'r:gz') as archive:
            archive.extractall(work, filter='data')
        tree = work / 'Picat'
        patch = SUPPORT / 'picat-wasm.patch'
        subprocess.run(['patch', '-p1', '--fuzz=0', '-i', str(patch)], cwd=tree, check=True)
        # The upstream TOAM bytecode's dispatch addresses must be the same
        # width as its VM words. Use the existing 32-bit representation.
        defines = '-DGC -DGCC -DPICAT -DSAT -DFANN_NO_DLL -DFANN'
        cflags = ('-O2 -fno-strict-aliasing -Dunix -DLINUX -DPOSIX '
                  '-Wno-int-conversion -Wno-implicit-function-declaration -Wno-incompatible-pointer-types')
        ldflags = ('-lm -sENVIRONMENT=worker -sMODULARIZE=1 -sEXPORT_NAME=createSpecialPicat '
                   '-sINVOKE_RUN=0 -sEXIT_RUNTIME=1 -sDYNAMIC_EXECUTION=0 -sALLOW_MEMORY_GROWTH=1 '
                   '-sINITIAL_MEMORY=67108864 -sMAXIMUM_MEMORY=536870912 -sSTACK_SIZE=4194304 '
                   '-sEXPORTED_RUNTIME_METHODS=FS,callMain,ENV --embed-file ../lib@/opt/picat/lib')
        emu = tree / 'emu'
        build_jobs = min(4, os.cpu_count() or 1)
        subprocess.run(['make', f'-j{build_jobs}', '-f', 'Makefile.linux64', 'EXT=.js',
                        f'CC=emcc {defines}', f'CPP=em++ {defines}', f'CFLAGS={cflags}', f'LFLAGS={ldflags}'],
                       cwd=emu, check=True)
        staged = work / 'stage'
        staged.mkdir()
        for name in ('picat.js', 'picat.wasm'):
            shutil.copyfile(emu / name, staged / name)
        notices = staged / 'licenses'
        shutil.copytree(LICENSES, notices)
        for path, name in [(tree / 'LICENSE', 'picat-LICENSE.txt'),
                           (emu / 'kissat' / 'LICENSE', 'kissat-LICENSE.txt'),
                           (emu / 'espresso' / 'COPYING', 'espresso-COPYING.txt')]:
            shutil.copyfile(path, notices / name)
        sources = staged / 'sources'
        sources.mkdir()
        for path in (source, patch, SUPPORT / 'README.md', SCRIPT):
            shutil.copyfile(path, sources / path.name)
        for asset in sorted(staged.rglob('*')):
            if asset.is_file():
                relative = asset.relative_to(staged)
                target = destination / relative
                target.parent.mkdir(parents=True, exist_ok=True)
                print(f'Staged {relative} ({asset.stat().st_size} bytes, sha256:{digest(asset)})')
                asset.replace(target)
    return {'picat': {'worker': 'special-picat', 'options': True}}


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('destination', nargs='?', help='Override the asset directory')
    stage(parser.parse_args().destination)
