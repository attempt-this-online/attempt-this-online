"""Build standalone browser filter CLIs with Emscripten 3.1.69.

Set ATO_FILTERS_SOURCE_CACHE to reuse downloaded archives for an offline build.
Run with an optional asset destination, e.g. /tmp/www/wasm/assets/filters.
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
FILTERS = FRONTEND / 'wasm' / 'filters'
BC = 'bc-1.08.2'
GAWK = 'gawk-5.3.2'
TCL = 'tcl-core-9-0-2'
SOURCES = {
    GAWK: ('https://ftp.gnu.org/gnu/gawk/gawk-5.3.2.tar.xz',
           'f8c3486509de705192138b00ef2c00bbbdd0e84c30d5c07d23fc73a9dc4cc9cc'),
    TCL: ('https://codeload.github.com/tcltk/tcl/tar.gz/refs/tags/core-9-0-2',
          '06c92b6d6e9023a101f3d3d3a12a1f2dd6707bf361d222a6faf29690189b5c69'),
    BC: ('https://ftp.gnu.org/gnu/bc/bc-1.08.2.tar.gz',
         'ae470fec429775653e042015edc928d07c8c3b2fc59765172a330d3d87785f86'),
}
LINK_FLAGS = [
    '-sENVIRONMENT=worker', '-sMODULARIZE=1', '-sEXPORT_NAME=createAtoFilter',
    '-sDYNAMIC_EXECUTION=0', '-sEXIT_RUNTIME=1', '-sALLOW_MEMORY_GROWTH=1',
    '-sMAXIMUM_MEMORY=268435456', '-sSTACK_SIZE=1048576', '-sSTACK_OVERFLOW_CHECK=2',
    '-sFORCE_FILESYSTEM=1', '-sEXPORTED_RUNTIME_METHODS=FS,callMain',
    '-sINCOMING_MODULE_JS_API=locateFile,noInitialRun,noFSInit,onExit,thisProgram',
]


def digest(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def unpack(name, cache, work):
    url, sha256 = SOURCES[name]
    archive = cache / (f'{name}.tar.xz' if name == GAWK else f'{name}.tar.gz')
    if not archive.is_file() or digest(archive) != sha256:
        with tempfile.TemporaryDirectory(dir=cache) as temp:
            incoming = Path(temp) / archive.name
            subprocess.run(['curl', '--fail', '--location', '--silent', '--show-error',
                            '--proto', '=https', '--proto-redir', '=https', '--max-time', '90',
                            '--output', str(incoming), url], check=True)
            if digest(incoming) != sha256:
                raise RuntimeError(f'{name} archive checksum mismatch')
            incoming.replace(archive)
    with tarfile.open(archive, 'r:*') as source:
        source.extractall(work, filter='data')
    return work / name, archive


def configure(cwd, *opts, **env):
    guess = next((path for path in (cwd / 'config.guess', cwd / 'build-aux' / 'config.guess')
                  if path.exists()), None)
    build = (subprocess.check_output([str(guess)], cwd=cwd, text=True).strip()
             if guess else f'{os.uname().machine}-pc-linux-gnu')
    subprocess.run(['emconfigure', './configure', f'--build={build}',
                    '--host=wasm32-unknown-emscripten', *opts],
                   cwd=cwd, env={**os.environ, **env}, check=True)


def make(cwd, *args):
    jobs = min(4, os.cpu_count() or 1)
    subprocess.run(['emmake', 'make', '-s', f'-j{jobs}', *args], cwd=cwd, check=True)


def build_dc(cache, work):
    src, archive = unpack(BC, cache, work)
    configure(src, '--without-readline', CFLAGS='-O2')
    make(src / 'lib')
    make(src / 'dc', 'EXEEXT=.js', 'AM_CFLAGS=-O2 -Wall -funsigned-char',
         'LDFLAGS=' + ' '.join(LINK_FLAGS))
    assets = {name: src / 'dc' / name for name in ('dc.js', 'dc.wasm')}
    assets['dc-license.txt'] = src / 'COPYING'
    assets[archive.name] = archive
    return assets


def build_awk(cache, work):
    src, archive = unpack(GAWK, cache, work)
    configure(src, '--disable-nls', '--disable-extensions', '--disable-pma',
              '--disable-mpfr', '--without-readline', CFLAGS='-O0')
    # Do not let Emscripten provide WebSocket-backed POSIX networking.
    config = src / 'config.h'
    config.write_text(config.read_text().replace('#define HAVE_SOCKETS 1',
                                                '/* Browser port: no host sockets. */'))
    make(src / 'support', 'CFLAGS=-O2')
    make(src, 'gawk.js', 'EXEEXT=.js', 'CFLAGS=-O2', 'LDFLAGS=' + ' '.join(LINK_FLAGS))
    return {'awk.js': src / 'gawk.js', 'gawk.wasm': src / 'gawk.wasm',
            'awk-license.txt': src / 'COPYING', archive.name: archive}


def build_tcl(cache, work):
    src, _ = unpack(TCL, cache, work)
    unix = src / 'unix'
    # The GitHub archive omits manifest.uuid; don't let make identify the
    # unpacked Tcl tree as whatever git repository happens to enclose it.
    (src / 'manifest.uuid').write_text(f'sha256-{SOURCES[TCL][1]}\n')
    configure(unix, '--disable-shared', '--disable-load', '--disable-zipfs',
              '--without-tzdata', '--without-system-libtommath', CFLAGS='-O0')
    # No native notifier thread or loadable modules in the browser. Pack Tcl's
    # script library directly into MEMFS, avoiding the native zipfs bootstrap.
    # Compile the small network-denial shim separately to avoid shell quoting paths.
    net = unix / 'no-network.o'
    subprocess.run(['emcc', '-O2', '-c', str(FILTERS / 'no-network.c'),
                    '-o', str(net)], check=True)
    flags = [*LINK_FLAGS, '-Wl,--wrap=socket', net.name,
             '--embed-file', '../library@/usr/local/lib/tcl9.0']
    make(unix, 'tclsh.js', 'EXE_SUFFIX=.js', 'CFLAGS=-O2 -DTCL_THREADS=0 -I../compat/zlib',
         'LDFLAGS=' + ' '.join(flags))
    return {'tcl.js': unix / 'tclsh.js', 'tclsh.wasm': unix / 'tclsh.wasm',
            'tcl-license.txt': src / 'license.terms',
            'tcl-libtommath-license.txt': src / 'libtommath' / 'LICENSE',
            'tcl-zlib-license.txt': src / 'compat' / 'zlib' / 'LICENSE'}


BUILDERS = {'dc': build_dc, 'awk': build_awk, 'tcl': build_tcl}


def stage(destination=None, languages=None):
    destination = Path(destination or FRONTEND / 'public' / 'wasm' / 'assets' / 'filters').resolve()
    version = subprocess.run(['emcc', '--version'], check=True, capture_output=True, text=True).stdout
    if not re.search(r'\b3\.1\.69\b', version.splitlines()[0]):
        raise RuntimeError(f'Expected Emscripten 3.1.69, got: {version}')
    cache = Path(os.environ.get('ATO_FILTERS_SOURCE_CACHE', FRONTEND / '.next' / 'cache' / 'ato-filters')).resolve()
    cache.mkdir(parents=True, exist_ok=True)
    destination.mkdir(parents=True, exist_ok=True)
    languages = tuple(languages or BUILDERS)
    with tempfile.TemporaryDirectory(dir=destination) as temp:
        work = Path(temp)
        assets = {}
        for name in languages:
            assets.update(BUILDERS[name](cache, work))
        assets['filters-sources.md'] = FILTERS / 'README.md'
        receipts = work / 'receipts'
        receipts.mkdir()
        for name, source in assets.items():
            asset = Path(shutil.copyfile(source, receipts / name))
            print(f'Staged {name} ({asset.stat().st_size} bytes, sha256:{digest(asset)})')
        for asset in receipts.iterdir():
            asset.replace(destination / asset.name)
    return {name: {'worker': 'filters', 'options': True} for name in languages}


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('destination', nargs='?', help='Override the asset directory')
    parser.add_argument('--language', action='append', choices=BUILDERS, help='Stage only this language (repeatable)')
    args = parser.parse_args()
    stage(args.destination, args.language)
