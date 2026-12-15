"""Build pinned Dirac, ngn/k and PARI/GP browser runtimes and ship their source.

Usage: python3 frontend/scripts/stage-math.py [destination]
Tools: curl, make, GCC, patch, dpkg-deb, Node, Perl, WASI SDK 34.0 and
Emscripten 3.1.69. ATO_MATH_SOURCE_CACHE and WASI_SDK_PATH support offline builds.
Set ATO_WASI_SOURCE_CACHE to require the pinned wasi-libc archive there.
"""
import argparse
import concurrent.futures
import hashlib
import os
import runpy
import shutil
import subprocess
import tarfile
import tempfile
from pathlib import Path


FRONTEND = Path(__file__).resolve().parents[1]
PORT = FRONTEND / 'wasm' / 'math'
WASM = FRONTEND / 'public' / 'wasm'
DIRAC = 'dirac-c1a2b9c42f2dba5c685da0769093e08fc27878f2'
K = 'ngn-k-a1dac7940934fd23d403b462d6f0ee09853d55a4'
GP = 'pari-2.17.0'
GLIBC = 'libc6-dev-x32-cross_2.41-11cross1_all.deb'
LINUX = 'linux-libc-dev-amd64-cross_6.12.38-1cross1_all.deb'
DEBIAN = 'https://deb.debian.org/debian/pool/main/c/'
EMSCRIPTEN = 'https://raw.githubusercontent.com/emscripten-core/emscripten/3.1.69/'
SOURCES = {
    DIRAC + '.tar.gz': ('https://codeload.github.com/kspalaiologos/dirac/tar.gz/' + DIRAC[6:],
                        '22c5da5cc1f4971e24f630c9db511c9662deb0a80896c6ec202154ea45337be7'),
    K + '.tar.gz': ('https://codeberg.org/ngn/k/archive/' + K[6:] + '.tar.gz',
                    'b602c41ee6e84f2a8b2cc84097060fe097cf120de4c69f9bdb91410ba0799a0a'),
    GP + '.tar.gz': ('https://pari.math.u-bordeaux.fr/pub/pari/OLD/2.17/' + GP + '.tar.gz',
                     'e723e7cef18d08c6ece2283af9a9b4d56077c22b4fce998faaa588d389b1aea8'),
    GLIBC: (DEBIAN + 'cross-toolchain-base-ports/' + GLIBC,
            '3dbd03c314c08911f3d34dd011b98ad7b4ead957ab29a6c65caa7362db506a2f'),
    LINUX: (DEBIAN + 'cross-toolchain-base/' + LINUX,
            'da463ddd3ee96b37c33f16da99c47b03b4e514888d3d853e73253ee73bd0d7d8'),
    'emscripten.txt': (EMSCRIPTEN + 'LICENSE',
                       '620a78084fc7ca97c0b5dea9abf891f3ffcadfdbf305276f099c9c4e12fc1d86'),
    'emscripten-musl.txt': (EMSCRIPTEN + 'system/lib/libc/musl/COPYRIGHT',
                            'f9bc4423732350eb0b3f7ed7e91d530298476f8fec0c6c427a1c04ade22655af'),
    'compiler-rt.txt': ('https://raw.githubusercontent.com/llvm/llvm-project/llvmorg-19.1.7/compiler-rt/LICENSE.TXT',
                        '1a8f1058753f1ba890de984e48f0242a3a5c29a6a8f2ed9fd813f36985387e8d'),
}
CATALOG = {'dirac': 'math-cli', 'k_ngn': 'math-ngn', 'pari_gp': 'math-gp'}
MAX_MEMORY = 268435456


def digest(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def download(name, cache):
    url, sha256 = SOURCES[name]
    path = cache / name
    if not path.is_file() or digest(path) != sha256:
        with tempfile.TemporaryDirectory(dir=cache) as temp:
            incoming = Path(temp) / name
            subprocess.run(['curl', '--fail', '--location', '--silent', '--show-error',
                            '--proto', '=https', '--proto-redir', '=https', '--max-time', '180',
                            '--output', str(incoming), url], check=True)
            if digest(incoming) != sha256:
                raise RuntimeError(f'{name} checksum mismatch')
            incoming.replace(path)
    return path


def unpack_libc(wasi, cache, work):
    shared = os.environ.get('ATO_WASI_SOURCE_CACHE')
    if shared is None:
        return wasi['unpack']('wasi-libc', cache, work)
    if not shared:
        raise ValueError('ATO_WASI_SOURCE_CACHE must name a populated directory')
    return wasi['unpack']('wasi-libc', Path(shared), work, offline=True)


def stage(destination=None):
    destination = Path(destination or WASM / 'assets' / 'math').resolve()
    native = runpy.run_path(str(FRONTEND / 'scripts' / 'stage-native.py'))
    wasi = runpy.run_path(str(FRONTEND / 'scripts' / 'stage-wasi.py'))
    sdk = native['sdk']()
    if not (sdk / 'VERSION').read_text().startswith('34.0\n'):
        raise RuntimeError('Expected WASI SDK 34.0')
    cc = str(sdk / 'bin' / 'clang')
    version = subprocess.run(['emcc', '--version'], check=True, capture_output=True, text=True).stdout
    if ' 3.1.69 ' not in version.splitlines()[0]:
        raise RuntimeError(f'Expected Emscripten 3.1.69: {version.splitlines()[0]}')
    destination.mkdir(parents=True, exist_ok=True)
    cache = Path(os.environ.get('ATO_MATH_SOURCE_CACHE', FRONTEND / '.next' / 'cache' / 'ato-math')).resolve()
    cache.mkdir(parents=True, exist_ok=True)
    with concurrent.futures.ThreadPoolExecutor(max_workers=4) as pool:
        artifacts = dict(zip(SOURCES, pool.map(lambda name: download(name, cache), SOURCES)))
    env = os.environ | {'LC_ALL': 'C', 'TZ': 'UTC'}

    def run(*cmd, cwd=None, overrides=None, stdin=None):
        subprocess.run(cmd, check=True, cwd=cwd, env=env | (overrides or {}), stdin=stdin)

    with tempfile.TemporaryDirectory(dir=destination) as temp:
        work = Path(temp)
        notices, source = work / 'notices', work / 'source'
        notices.mkdir()
        source.mkdir()
        for name in (DIRAC, K, GP):
            archive = artifacts[name + '.tar.gz']
            with tarfile.open(archive, 'r:gz') as tar:
                tar.extractall(work, filter='data')
            shutil.copyfile(archive, source / archive.name)
        libc, libc_archive = unpack_libc(wasi, cache, work)
        shutil.copyfile(libc_archive, source / libc_archive.name)
        dirac, ngn, gp = work / DIRAC, work / 'k', work / GP
        for name, origin in {'dirac.txt': dirac / 'LICENSE', 'ngn-k.txt': ngn / 'LICENSE',
                             'pari-gp.txt': gp / 'COPYING',
                             'wasi-musl.txt': libc / 'libc-top-half' / 'musl' / 'COPYRIGHT',
                             'wasi-cloudlibc.txt': libc / 'libc-bottom-half' / 'cloudlibc' / 'LICENSE',
                             **{'wasi-' + p.name: p for p in libc.glob('LICENSE*') if p.is_file()},
                             **{p: artifacts[p] for p in SOURCES if p.endswith('.txt')}}.items():
            shutil.copyfile(origin, notices / name)

        run(cc, '-O2', f'-Wl,--max-memory={MAX_MEMORY},-z,stack-size=1048576,--strip-all',
            'dirac.c', '-o', str(work / 'dirac.wasm'), cwd=dirac)
        headers = work / 'headers'
        for p in (GLIBC, LINUX):
            run('dpkg-deb', '-x', str(artifacts[p]), str(headers))
        run('make', 'o/w/fs.h', 'CC=gcc -Wno-discarded-qualifiers', cwd=ngn)
        with (PORT / 'ngn-k.patch').open('rb') as patch:
            run('patch', '-p1', cwd=ngn, stdin=patch)
        run(cc, '@opts', '-Oz', '-nostdlib', '-ffreestanding', '--target=wasm32',
            '-U__SIZEOF_INT128__', '-Dwasm', '-D__x86_64__', '-D__ILP32__', '-Wno-macro-redefined',
            '-I' + str(headers / 'usr/x86_64-linux-gnux32/include'),
            '-I' + str(headers / 'usr/x86_64-linux-gnu/include'),
            *(p.name for p in sorted(ngn.glob('*.c'))),
            '-Wl,--export=main,--export=open,--export=close,--export=write,--export=__heap_base',
            f'-Wl,--no-entry,--initial-memory=33554432,--max-memory={MAX_MEMORY},-z,stack-size=8388608',
            '-Wl,--allow-undefined,--strip-all', '-o', str(work / 'k_ngn.wasm'), cwd=ngn)
        with (PORT / 'pari-gp.patch').open('rb') as patch:
            run('patch', '-p1', cwd=gp, stdin=patch)
        run('./Configure', '--host=wasm32-emscripten', '--static', '--without-gmp', '--without-readline',
            '--graphic=none', '--disable-mmap', '--prefix=/usr', cwd=gp, stdin=subprocess.DEVNULL,
            overrides={'CC': 'emcc', 'RUNTEST': 'node --no-experimental-fetch',
                       'CFLAGS': '-sWASM_ASYNC_COMPILATION=0'})
        flags = ('-O2 -sENVIRONMENT=worker -sMODULARIZE=1 -sEXPORT_NAME=createMathGP -sINVOKE_RUN=0 '
                 '-sEXIT_RUNTIME=1 -sDYNAMIC_EXECUTION=0 -sALLOW_MEMORY_GROWTH=1 -sSTACK_SIZE=4194304 '
                 f'-sMAXIMUM_MEMORY={MAX_MEMORY} -sEXPORTED_RUNTIME_METHODS=FS,callMain,ENV '
                 '-sINCOMING_MODULE_JS_API=arguments,locateFile,preRun,print,printErr,wasmBinary,onExit')
        gpbuild = gp / 'Oemscripten-wasm32'
        run('make', '-j4', 'gp-sta.js', 'CFLAGS=-O2 -fno-strict-aliasing', 'LDFLAGS=' + flags,
            'AR=emar', 'RANLIB=emranlib', cwd=gpbuild)
        for ext in ('js', 'wasm'):
            shutil.copyfile(gpbuild / ('gp-sta.' + ext), work / ('pari_gp.' + ext))

        for p in (Path(__file__), FRONTEND / 'scripts' / 'stage-native.py', FRONTEND / 'scripts' / 'stage-wasi.py',
                  *PORT.iterdir(), *WASM.glob('math-*.js')):
            shutil.copyfile(p, source / p.name)
        for directory in (notices, source):
            target = destination / directory.name
            target.mkdir(exist_ok=True)
            for path in directory.iterdir():
                path.replace(target / path.name)
        for item in sorted(work.glob('*.wasm')) + [work / 'pari_gp.js']:
            print(f'Staged {item.name} ({item.stat().st_size} bytes, sha256:{digest(item)})')
            item.replace(destination / item.name)
    return {key: {'worker': worker, 'options': True} for key, worker in CATALOG.items()}


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('destination', nargs='?', help='Override the asset directory')
    stage(parser.parse_args().destination)
