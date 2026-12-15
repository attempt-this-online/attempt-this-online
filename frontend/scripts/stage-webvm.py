"""Stage CBQN and Goal CLI Wasm, using Emscripten 3.1.69 and Go 1.24.4.

Set ATO_WEBVM_SOURCE_CACHE to reuse verified source archives offline.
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
CBQN_REV = '76141f6fe642f87364be1c61894d60c5d22ca0bf'
BYTECODE_REV = '3df8ae563a626ff7ae0683643092f0c3bc2481e5'
SOURCES = {
    'cbqn': (f'https://codeload.github.com/dzaima/CBQN/tar.gz/{CBQN_REV}',
             'ff5d3b50d17f8171cc8a11ddd0fe318c148c0ea85b262c6f578b73e4f80f8410'),
    'cbqn-bytecode': (f'https://codeload.github.com/dzaima/CBQN/tar.gz/{BYTECODE_REV}',
                      '4dd4a16446585cdc37bd1463f4e22cc08444647bcfe9c0260c5003d9997412de'),
    'goal': ('https://codeberg.org/anaseto/goal/archive/v1.0.0.tar.gz',
             '61abb37e57b27f2e7c810552118ac0f4dbd6bfefbd2d614b877af79d9349fb9c'),
    'wasi-shim': ('https://registry.npmjs.org/@bjorn3/browser_wasi_shim/-/browser_wasi_shim-0.4.2.tgz',
                  '9c0281520d0e99f027ec7c1c79b4036c0f8168ed9bf98aba19db4737a1333782'),
}


def digest(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def unpack(name, cache, work):
    url, sha256 = SOURCES[name]
    archive = cache / f'{name}-{sha256[:12]}.tar.gz'
    if not archive.is_file() or digest(archive) != sha256:
        with tempfile.TemporaryDirectory(dir=cache) as temp:
            incoming = Path(temp) / archive.name
            subprocess.run(['curl', '--fail', '--location', '--silent', '--show-error',
                            '--proto', '=https', '--proto-redir', '=https', '--max-time', '60',
                            '--output', str(incoming), url], check=True)
            if digest(incoming) != sha256:
                raise RuntimeError(f'{name} archive checksum mismatch')
            incoming.replace(archive)
    with tarfile.open(archive, 'r:gz') as source:
        source.extractall(work, filter='data')
    return archive


def build_cbqn(work, staged):
    compiler = os.environ.get('EMCC', 'emcc')
    version = subprocess.check_output([compiler, '--version'], text=True).splitlines()[0]
    if not re.search(r'\b3\.1\.69\b', version):
        raise RuntimeError(f'Expected Emscripten 3.1.69, got: {version}')
    source = work / f'CBQN-{CBQN_REV}'
    generator = work / f'CBQN-{BYTECODE_REV}'
    for name in ('compiles', 'formatter', 'runtime0', 'runtime1', 'src', 'explain'):
        shutil.copyfile(generator / 'src' / 'gen' / name, source / 'src' / 'gen' / name)
    (source / 'src' / 'gen' / 'customRuntime').touch()
    flags = [
        '-sMODULARIZE=1', '-sEXPORT_NAME=createAtoCbqn', '-sENVIRONMENT=worker',
        '-sDYNAMIC_EXECUTION=0', '-sEXIT_RUNTIME=1', '-sALLOW_MEMORY_GROWTH=1',
        '-sMAXIMUM_MEMORY=268435456', '-sSTACK_SIZE=8388608', '-sSTACK_OVERFLOW_CHECK=2',
        '-sEXPORTED_RUNTIME_METHODS=FS,callMain',
        '-sINCOMING_MODULE_JS_API=locateFile,noInitialRun,noFSInit,onExit,thisProgram',
    ]
    # WASM disables system process/arch-specific code. Unlike upstream's EMCC target,
    # do not define EMCC (which swaps main(argc, argv) for a web REPL entry point).
    # Upstream file.c assumes the host's other libc headers include errno.h.
    subprocess.run(['make', 'c', f'CC={compiler}', 'FFI=0', 'PIE=', 'LD_LIBS=',
                    'OUTPUT=cbqn.js', 'force_build_dir=obj/emscripten',
                    'f=-DWASM -O3 -include errno.h', 'lf=' + ' '.join(flags)],
                   cwd=source, check=True)
    shutil.copyfile(source / 'cbqn.js', staged / 'cbqn.js')
    shutil.copyfile(source / 'obj' / 'emscripten' / 'BQN.wasm', staged / 'BQN.wasm')
    shutil.copyfile(source / 'LICENSE', staged / 'cbqn-license.txt')
    # Emscripten emits runtime JS and links compiler runtime/libc code into Wasm.
    notice = Path(os.environ.get('ATO_EMSCRIPTEN_NOTICE', '/usr/share/doc/emscripten/copyright'))
    shutil.copyfile(notice, staged / 'emscripten-notice.txt')


def build_goal(work, staged):
    compiler = os.environ.get('ATO_WEBVM_GO', 'go')
    env = dict(os.environ, GOOS='wasip1', GOARCH='wasm', CGO_ENABLED='0', GOTOOLCHAIN='local',
               GOPROXY='off', GOWORK='off', GOFLAGS='')
    version = subprocess.check_output([compiler, 'version'], env=env, text=True).split()
    if version[2] != 'go1.24.4':
        raise RuntimeError(f'Expected Go 1.24.4, got: {" ".join(version)}')
    source = work / 'goal'
    subprocess.run([compiler, 'build', '-trimpath', '-ldflags=-buildid= -s -w',
                    '-o', str(staged / 'goal.wasm'), './cmd/goal'], cwd=source, env=env, check=True)
    shutil.copyfile(source / 'LICENSE', staged / 'goal-license.txt')
    for notice in ('go-license.txt', 'go-patents.txt'):
        shutil.copyfile(FRONTEND / 'wasm' / 'webvm' / notice, staged / notice)
    shim = work / 'package'
    (staged / 'wasi').mkdir()
    for name in ('wasi.js', 'fs_mem.js', 'wasi_defs.js', 'fd.js', 'debug.js'):
        shutil.copyfile(shim / 'dist' / name, staged / 'wasi' / name)
    for name in ('LICENSE-MIT', 'LICENSE-APACHE'):
        shutil.copyfile(shim / name, staged / 'wasi' / name)


def stage(destination=None):
    destination = Path(destination or FRONTEND / 'public' / 'wasm' / 'assets' / 'webvm').resolve()
    cache = Path(os.environ.get('ATO_WEBVM_SOURCE_CACHE', FRONTEND / '.next' / 'cache' / 'ato-webvm'))
    cache.mkdir(parents=True, exist_ok=True)
    destination.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=destination) as temp:
        work = Path(temp)
        staged = work / 'staged'
        staged.mkdir()
        archives = {name: unpack(name, cache, work) for name in SOURCES}
        build_cbqn(work, staged)
        # Offer the GPL runtime's corresponding source from the same origin as its Wasm.
        for name in ('cbqn', 'cbqn-bytecode'):
            shutil.copyfile(archives[name], staged / f'{name}-source.tar.gz')
        shutil.copyfile(Path(__file__), staged / 'stage-webvm.py.txt')
        shutil.copyfile(FRONTEND / 'public' / 'wasm' / 'webvm-cli.js', staged / 'webvm-cli.js.txt')
        build_goal(work, staged)
        for asset in sorted(staged.rglob('*')):
            if asset.is_file():
                name = asset.relative_to(staged)
                print(f'Staged webvm/{name} ({asset.stat().st_size} bytes, sha256:{digest(asset)})')
                (destination / name).parent.mkdir(parents=True, exist_ok=True)
                asset.replace(destination / name)
    return {name: {'worker': 'webvm-cli', 'options': True} for name in ('bqn', 'goal')}


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('destination', nargs='?', help='Override the asset directory')
    stage(parser.parse_args().destination)
