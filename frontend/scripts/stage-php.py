"""Build the browser PHP CLI from upstream source with Debian Emscripten 3.1.69.

Usage: python3 frontend/scripts/stage-php.py [assets-directory]
Requires curl, make, gcc, gawk, pkg-config, bison, re2c, patch and emcc. Set
ATO_PHP_SOURCE_CACHE to reuse downloaded archives for an offline build.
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
VERSION = '8.5.13'
ARCHIVE = f'php-{VERSION}.tar.xz'
URL = f'https://www.php.net/distributions/{ARCHIVE}'
SHA256 = '607602acaf0c3061818e9916ec44a058e8b3d43959a83862b9cd3ec7bf5b785f'
CONFIGURE = (
    '--host=wasm32-unknown-emscripten', '--disable-all',
    '--enable-cli', '--disable-cgi', '--disable-phpdbg', '--without-pear',
    '--without-pcre-jit', '--disable-opcache-jit', '--disable-huge-code-pages',
    '--enable-ctype', '--enable-filter', '--enable-tokenizer', '--enable-phar',
    '--enable-session', '--enable-mbstring', '--disable-mbregex', '--without-iconv',
    '--with-config-file-path=/etc', '--with-config-file-scan-dir=',
)
LINK = (
    '-sENVIRONMENT=worker', '-sMODULARIZE=1', '-sEXPORT_NAME=createAtoPhp',
    '-sDYNAMIC_EXECUTION=0', '-sEXIT_RUNTIME=1', '-sALLOW_MEMORY_GROWTH=1',
    '-sMAXIMUM_MEMORY=268435456', '-sSTACK_SIZE=4194304', '-sSTACK_OVERFLOW_CHECK=2',
    '-sEXPORTED_RUNTIME_METHODS=FS,callMain',
    '-sINCOMING_MODULE_JS_API=locateFile,noInitialRun,noFSInit,onExit,thisProgram',
    '-Wl,--wrap=socket',
)


def digest(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def get_archive(cache):
    path = cache / ARCHIVE
    if path.is_file() and digest(path) == SHA256:
        return path
    with tempfile.TemporaryDirectory(dir=cache) as tmp:
        incoming = Path(tmp) / ARCHIVE
        subprocess.run(['curl', '--fail', '--location', '--silent', '--show-error',
                        '--proto', '=https', '--proto-redir', '=https', '--max-time', '90',
                        '--output', str(incoming), URL], check=True)
        if digest(incoming) != SHA256:
            raise RuntimeError(f'{ARCHIVE} checksum mismatch')
        incoming.replace(path)
    return path


def notices(src, destination):
    files = ['LICENSE', 'Zend/LICENSE', 'TSRM/LICENSE', 'ext/date/lib/LICENSE.rst',
             'ext/mbstring/libmbfl/LICENSE', 'ext/standard/libavifinfo/LICENSE',
             'ext/uri/uriparser/COPYING.BSD-3-Clause', 'ext/lexbor/LICENSE']
    texts = [f'{name}\n\n{(src / name).read_text()}' for name in files]
    # The php-src tarball embeds the bundled PCRE2 license in source headers.
    pattern = r'/\* PCRE is a library.*?\*/'
    pcre_headers = set()
    for path in sorted((src / 'ext' / 'pcre' / 'pcre2lib').glob('*.[ch]')):
        with path.open(errors='replace') as source:
            match = re.search(pattern, source.read(8192), re.DOTALL)
        if match and match[0] not in pcre_headers:
            pcre_headers.add(match[0])
            texts.append(f'{path.relative_to(src)}\n\n{match[0]}')
    destination.write_text('\n\n'.join(texts) + '\n')


def stage(destination=None):
    destination = Path(destination or FRONTEND / 'public' / 'wasm' / 'assets' / 'php').resolve()
    destination.mkdir(parents=True, exist_ok=True)
    compiler = os.environ.get('EMCC', 'emcc')
    version = subprocess.run([compiler, '--version'], check=True, capture_output=True, text=True).stdout
    if not re.search(r'\b3\.1\.69\b', version.splitlines()[0]):
        raise RuntimeError(f'Expected Emscripten 3.1.69, got: {version}')
    cache = Path(os.environ.get('ATO_PHP_SOURCE_CACHE', FRONTEND / '.next' / 'cache' / 'ato-php'))
    cache.mkdir(parents=True, exist_ok=True)
    archive = get_archive(cache)
    env = {**os.environ, 'CC': compiler, 'CXX': 'em++', 'AR': 'emar', 'RANLIB': 'emranlib',
           'CFLAGS': '-O2', 'CONFIG_SITE': '/dev/null', 'PKG_CONFIG_LIBDIR': '/nonexistent',
           'ac_cv_func_fork': 'no', 'ac_cv_func_getpwnam_r': 'no'}
    with tempfile.TemporaryDirectory(prefix='ato-build-', dir=destination) as tmp:
        work = Path(tmp)
        with tarfile.open(archive, 'r:xz') as source:
            source.extractall(work, filter='data')
        src = work / f'php-{VERSION}'
        # Emscripten 3.1.69 declares reallocarray but cannot link it.
        for name in ('emscripten-reallocarray.patch', 'emscripten-no-fibers.patch', 'emscripten-zend-alloc.patch'):
            with (FRONTEND / 'wasm/php' / name).open('rb') as patch:
                subprocess.run(['patch', '-p1'], stdin=patch, cwd=src, check=True)
        build = subprocess.check_output(['sh', 'build/config.guess'], cwd=src, text=True).strip()
        subprocess.run(['./configure', f'--build={build}', *CONFIGURE], cwd=src, env=env, check=True)
        subprocess.run([compiler, '-O2', '-c', str(FRONTEND / 'wasm/php/emscripten-platform.c'),
                        '-o', 'ato-platform.o'], cwd=src, check=True)
        jobs = max(1, int(os.environ.get('ATO_PHP_BUILD_JOBS', '4')))
        subprocess.run(['make', f'-j{jobs}', 'cli', 'SAPI_CLI_PATH=sapi/cli/php-cli.js',
                        'EXTRA_LDFLAGS_PROGRAM=ato-platform.o ' + ' '.join(LINK)],
                       cwd=src, env=env, check=True)
        notices(src, work / 'php-license.txt')
        license_path = Path('/usr/share/doc/emscripten/copyright')
        shutil.copyfile(license_path, work / 'emscripten-license.txt')
        for path in (src / 'sapi/cli/php-cli.js', src / 'sapi/cli/php-cli.wasm',
                     work / 'php-license.txt', work / 'emscripten-license.txt'):
            print(f'Staged {path.name} ({path.stat().st_size} bytes, sha256:{digest(path)})')
            path.replace(destination / path.name)
    return {'php': {'worker': 'php', 'options': True}}


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('destination', nargs='?', help='Override the asset directory')
    stage(parser.parse_args().destination)
