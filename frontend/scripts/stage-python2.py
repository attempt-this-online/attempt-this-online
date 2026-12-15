"""Build CPython 2.7.18 for browser Workers with Emscripten 3.1.69.

Run: python3 frontend/scripts/stage-python2.py [asset directory]
ATO_PYTHON2_SOURCE_CACHE: optional cache of the two checksum-pinned source archives.
ATO_EMSCRIPTEN_COPYRIGHT: path to the toolchain's third-party notices when not
using the Debian emscripten package.
"""
import argparse
import hashlib
import os
import re
import shutil
import subprocess
import sysconfig
import tarfile
import tempfile
import zipfile
from pathlib import Path


FRONTEND = Path(__file__).resolve().parents[1]
PORT = FRONTEND / 'wasm' / 'python2'
PYTHON = 'Python-2.7.18'
ZLIB = 'zlib-1.3.1'
SOURCES = {
    PYTHON: ('https://www.python.org/ftp/python/2.7.18/Python-2.7.18.tgz',
             'da3080e3b488f648a3d7a4560ddee895284c3380b11d6de75edb986526b9a814'),
    ZLIB: ('https://zlib.net/fossils/zlib-1.3.1.tar.gz',
           '9a93b2b7dfdac77ceba5a558a580e74667dd6fede4585b91eefb60f03b72df23'),
}
ASSETS = ('python.js', 'python.wasm', 'python27.zip', 'os.py',
          'python-license.txt', 'zlib-license.txt', 'emscripten-copyright.txt')
CPYTHON_CONFIG = {
    # The source release contains the generated grammar; `make python.js`
    # does not use a native Python 2 to build extensions or bytecode.
    'PYTHON_FOR_BUILD': 'false',
    'MACHDEP': 'emscripten',
    'ac_cv_file__dev_ptmx': 'no',
    'ac_cv_file__dev_ptc': 'no',
    'ac_cv_func_dlopen': 'no',
    'ac_cv_func_dlsym': 'no',
    'ac_cv_func_execv': 'no',
    'ac_cv_func_fork': 'no',
    'ac_cv_func_forkpty': 'no',
    'ac_cv_func_kill': 'no',
    'ac_cv_func_openpty': 'no',
    'ac_cv_func_posix_spawn': 'no',
    'ac_cv_func_system': 'no',
    'ac_cv_func_vfork': 'no',
    'ac_cv_have_long_long_format': 'yes',
    'ac_cv_header_sys_socket_h': 'no',
    'ac_cv_little_endian_double': 'yes',  # Guaranteed IEEE binary64 on wasm32.
    'ac_cv_working_tzset': 'yes',
}
LDFLAGS = (
    '-O2 -sENVIRONMENT=worker -sMODULARIZE=1 -sEXPORT_NAME=createAtoPython2 '
    '-sDYNAMIC_EXECUTION=0 -sEXIT_RUNTIME=1 -sALLOW_MEMORY_GROWTH=1 '
    '-sMAXIMUM_MEMORY=268435456 -sSTACK_SIZE=2097152 -sSTACK_OVERFLOW_CHECK=2 '
    '-sEMULATE_FUNCTION_POINTER_CASTS=1 -sEXPORTED_RUNTIME_METHODS=FS,callMain '
    '-sINCOMING_MODULE_JS_API=locateFile,noInitialRun,noFSInit,onExit,thisProgram'
)


def digest(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def unpack(name, cache, work):
    url, checksum = SOURCES[name]
    archive = cache / url.rsplit('/', 1)[-1]
    if not archive.is_file() or digest(archive) != checksum:
        with tempfile.TemporaryDirectory(dir=cache) as temp:
            incoming = Path(temp) / archive.name
            subprocess.run(['curl', '--fail', '--location', '--silent', '--show-error',
                            '--proto', '=https', '--proto-redir', '=https', '--max-time', '90',
                            '--output', incoming, url], check=True)
            if digest(incoming) != checksum:
                raise RuntimeError(f'{name} archive checksum mismatch')
            incoming.replace(archive)
    with tarfile.open(archive, 'r:gz') as source:
        source.extractall(work, filter='data')
    return work / name


def configure_library(python):
    # Normal builds generate this with the native interpreter after linking.
    # Supply target header data with no native compiler or build-directory paths.
    with (python / 'pyconfig.h').open() as header:
        features = sysconfig.parse_config_h(header)
    features.update(MACHDEP='emscripten', VERSION='2.7', Py_ENABLE_SHARED=0)
    (python / 'Lib' / '_sysconfigdata.py').write_text(
        f'build_time_vars = {dict(sorted(features.items()))!r}\n', encoding='ascii',
    )


def package_library(source, destination):
    omitted = {'test', 'tests', 'ensurepip', 'idlelib', 'lib-tk'}
    # Use stable mtimes and paths, and let Python's zipimport read this directly
    # via its standard prefix without a JS decompression library.
    with zipfile.ZipFile(destination, 'w') as archive:
        for path in sorted(source.rglob('*')):
            rel = path.relative_to(source)
            if not path.is_file() or any(part in omitted for part in rel.parts):
                continue
            info = zipfile.ZipInfo(rel.as_posix(), date_time=(2020, 4, 20, 0, 0, 0))
            info.create_system = 3
            archive.writestr(info, path.read_bytes(), compress_type=zipfile.ZIP_DEFLATED)


def stage(destination=None):
    destination = Path(destination or FRONTEND / 'public' / 'wasm' / 'assets' / 'python2').resolve()
    version = subprocess.run(['emcc', '--version'], check=True, capture_output=True, text=True).stdout
    if not re.search(r'\b3\.1\.69\b', version.splitlines()[0]):
        raise RuntimeError(f'Expected Emscripten 3.1.69, got: {version}')
    emscripten_notice = Path(os.environ.get('ATO_EMSCRIPTEN_COPYRIGHT', '/usr/share/doc/emscripten/copyright')).resolve()
    if not emscripten_notice.is_file():
        raise RuntimeError('Set ATO_EMSCRIPTEN_COPYRIGHT to the toolchain third-party notices')
    cache = Path(os.environ.get('ATO_PYTHON2_SOURCE_CACHE', FRONTEND / '.next' / 'cache' / 'ato-python2')).resolve()
    cache.mkdir(parents=True, exist_ok=True)
    destination.mkdir(parents=True, exist_ok=True)
    build_env = {**os.environ, 'LC_ALL': 'C', 'TZ': 'UTC', 'SOURCE_DATE_EPOCH': '1587340800'}
    jobs = f'-j{min(os.cpu_count() or 1, 6)}'
    with tempfile.TemporaryDirectory(prefix='ato-python2-') as temp:
        work = Path(temp)
        zlib = unpack(ZLIB, cache, work)
        python = unpack(PYTHON, cache, work)
        subprocess.run(['emconfigure', './configure', '--static'], cwd=zlib,
                       env={**build_env, 'CFLAGS': '-O2'}, check=True)
        subprocess.run(['emmake', 'make', jobs, 'libz.a'], cwd=zlib, env=build_env, check=True)
        for name in ('disable-processes.patch', 'parser-symbol.patch'):
            with (PORT / name).open('rb') as patch:
                subprocess.run(['patch', '-p1'], stdin=patch, cwd=python, check=True)
        shutil.copyfile(PORT / 'Setup.local', python / 'Modules' / 'Setup.local')
        build = subprocess.run(['sh', './config.guess'], cwd=python, env=build_env, check=True,
                               capture_output=True, text=True).stdout.strip()
        # CPython 2 configure recognizes the wasm32 CPU but not the Emscripten
        # OS triplet. Use its Linux/POSIX probe path, with emcc supplying the
        # target headers, data model and libc and MACHDEP naming the real host.
        subprocess.run(['emconfigure', './configure', f'--build={build}',
                        '--host=wasm32-unknown-linux', '--prefix=/usr/local',
                        '--without-ensurepip', '--disable-ipv6', '--disable-shared',
                        '--without-threads', '--enable-unicode=ucs4'], cwd=python,
                       env={**build_env, **CPYTHON_CONFIG,
                            'CFLAGS': '-O2 -Wno-int-conversion -Wno-incompatible-function-pointer-types'},
                       check=True)
        subprocess.run(['emmake', 'make', jobs, 'BUILDPYTHON=python.js', f'LDFLAGS={LDFLAGS}',
                        f'LDLAST={zlib / "libz.a"}', 'python.js'], cwd=python, env=build_env, check=True)
        with tempfile.TemporaryDirectory(dir=destination) as publish:
            publish = Path(publish)
            shutil.copyfile(python / 'python.js', publish / 'python.js')
            shutil.copyfile(python / 'python.wasm', publish / 'python.wasm')
            configure_library(python)
            package_library(python / 'Lib', publish / 'python27.zip')
            # Native getpath.c checks os.py on disk before adding its sibling ZIP.
            shutil.copyfile(python / 'Lib' / 'os.py', publish / 'os.py')
            shutil.copyfile(python / 'LICENSE', publish / 'python-license.txt')
            shutil.copyfile(zlib / 'LICENSE', publish / 'zlib-license.txt')
            shutil.copyfile(emscripten_notice, publish / 'emscripten-copyright.txt')
            for name in ASSETS:
                path = publish / name
                print(f'Staged {name} ({path.stat().st_size} bytes, sha256:{digest(path)})')
                path.replace(destination / name)
    return {'python2': {'worker': 'python2', 'options': True}}


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('destination', nargs='?', help='Override the asset directory')
    stage(parser.parse_args().destination)
