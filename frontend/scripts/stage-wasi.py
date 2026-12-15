"""Cross-build original command-line tools for the browser using pinned WASI SDK 34.0.

Usage: python3 frontend/scripts/stage-wasi.py [destination]
Tools: curl, make, patch, host C tools. WASI_SDK_PATH may select an installed
SDK 34.0; ATO_WASI_SOURCE_CACHE may point to a populated offline source cache.
"""
import argparse
import hashlib
import os
import runpy
import shutil
import subprocess
import tarfile
import tempfile
from pathlib import Path


FRONTEND = Path(__file__).resolve().parents[1]
PORT = FRONTEND / 'wasm' / 'wasi'
SOURCES = {
    'bc': ('https://ftp.gnu.org/gnu/bc/bc-1.08.2.tar.gz',
           'ae470fec429775653e042015edc928d07c8c3b2fc59765172a330d3d87785f86', 'bc-1.08.2'),
    'bracmat': ('https://codeload.github.com/BartJongejan/Bracmat/tar.gz/f151843735bf5cb60ef056c0023110329845d8f1',
                '3b2a3770d536e64eb4ec5117bcb6a12021a6c45b1440c5369d9da0712a25d7f6',
                'Bracmat-f151843735bf5cb60ef056c0023110329845d8f1'),
    'jq': ('https://github.com/jqlang/jq/releases/download/jq-1.8.1/jq-1.8.1.tar.gz',
           '2be64e7129cecb11d5906290eba10af694fb9e3e7f9fc208a311dc33ca837eb0', 'jq-1.8.1'),
    'lolcode': ('https://codeload.github.com/justinmeza/lci/tar.gz/refs/tags/v0.11.2',
                'cb1065936d3a7463928dcddfc345a8d7d8602678394efc0e54981f9dd98c27d2', 'lci-0.11.2'),
    'sed': ('https://ftp.gnu.org/gnu/sed/sed-4.9.tar.xz',
            '6e226b732e1cd739464ad6862bd1a1aba42d7982922da7a53519631d24975181', 'sed-4.9'),
    'wasi-libc': ('https://codeload.github.com/WebAssembly/wasi-libc/tar.gz/2e6fb9d8ee0c',
                  '53862d600b56f674e3b019cefa598ab34e64454d4c925cfd3106f3cd12f3094d',
                  'wasi-libc-2e6fb9d8ee0c'),
}
CATALOG = ('bc', 'bracmat', 'jq', 'lolcode', 'sed')
HOST = '--host=wasm32-unknown-wasi'
LINK = ['-Wl,--max-memory=268435456', '-Wl,-z,stack-size=1048576', '-Wl,--strip-all']
SIGNAL = '-D_WASI_EMULATED_SIGNAL'
CLOCKS = '-D_WASI_EMULATED_PROCESS_CLOCKS'


def digest(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def unpack(name, cache, work, *, offline=False):
    url, sha256, dirname = SOURCES[name]
    archive = cache / (dirname + ('.tar.xz' if url.endswith('.tar.xz') else '.tar.gz'))
    if not archive.is_file() or digest(archive) != sha256:
        if offline:
            raise ValueError(f'Missing or incorrect pinned WASI archive: {archive}')
        with tempfile.TemporaryDirectory(dir=cache) as temp:
            incoming = Path(temp) / archive.name
            subprocess.run(['curl', '--fail', '--location', '--silent', '--show-error',
                            '--proto', '=https', '--proto-redir', '=https', '--max-time', '180',
                            '--output', str(incoming), url], check=True)
            if digest(incoming) != sha256:
                raise RuntimeError(f'{name} archive checksum mismatch')
            incoming.replace(archive)
    with tarfile.open(archive, 'r:*') as source:
        source.extractall(work, filter='data')
    return work / dirname, archive


def stage(destination=None):
    destination = Path(destination or FRONTEND / 'public' / 'wasm' / 'assets' / 'wasi').resolve()
    sdk = runpy.run_path(str(FRONTEND / 'scripts' / 'stage-native.py'))['sdk']()
    cc = str(sdk / 'bin' / 'clang')
    if not (sdk / 'VERSION').read_text().startswith('34.0\n'):
        raise RuntimeError('Expected WASI SDK 34.0')
    cache = Path(os.environ.get('ATO_WASI_SOURCE_CACHE', FRONTEND / '.next' / 'cache' / 'ato-wasi'))
    cache.mkdir(parents=True, exist_ok=True)
    destination.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=destination) as temp:
        work = Path(temp)
        bc, bc_archive = unpack('bc', cache, work)
        bracmat, bracmat_archive = unpack('bracmat', cache, work)
        jq, _ = unpack('jq', cache, work)
        lci, lci_archive = unpack('lolcode', cache, work)
        sed, sed_archive = unpack('sed', cache, work)
        libc, libc_archive = unpack('wasi-libc', cache, work)
        cwd_obj = work / 'ato-cwd.o'
        env = os.environ | {
            'CC': cc, 'AR': str(sdk / 'bin' / 'llvm-ar'), 'RANLIB': str(sdk / 'bin' / 'llvm-ranlib'),
            'CFLAGS': '-O2', 'CPPFLAGS': '', 'LDFLAGS': ' '.join(LINK),
            'LIBS': '', 'LC_ALL': 'C', 'TZ': 'UTC',
        }

        def run(*cmd, cwd=None, overrides=None, stdin=None):
            subprocess.run(cmd, check=True, cwd=cwd, env=env | (overrides or {}), stdin=stdin)

        run(cc, '-O2', '-c', str(PORT / 'cwd.c'), '-o', str(cwd_obj))
        make = ('make', '-j4')
        sig = {'CPPFLAGS': SIGNAL, 'LIBS': '-lwasi-emulated-signal'}
        run('./configure', HOST, '--without-readline', cwd=bc, overrides=sig)
        run(*make, '-C', 'lib', cwd=bc)
        run(*make, '-C', 'bc', 'bc', 'LDFLAGS=' + ' '.join(LINK + [str(cwd_obj)]), cwd=bc)
        run(cc, '-O2', *LINK, '-DNO_SYSTEM_CALL', CLOCKS, '-o', str(work / 'bracmat.wasm'),
            'bracmat.c', 'xml.c', 'json.c', 'unicaseconv.c', 'unichartypes.c', str(cwd_obj),
            '-lwasi-emulated-process-clocks', cwd=bracmat / 'src')
        run('./configure', HOST, '--with-oniguruma=builtin', '--disable-docs', '--disable-shared',
            '--disable-maintainer-mode', cwd=jq, overrides=sig)
        with (jq / 'src' / 'main.c').open('ab') as source:
            source.write(b'\n' + (PORT / 'cwd.c').read_bytes())
        run(*make, 'all', cwd=jq)
        with (PORT / 'lci.patch').open('rb') as patch:
            run('patch', '-p1', cwd=lci, stdin=patch)
        run(cc, '-O2', *LINK, '-o', str(work / 'lolcode.wasm'),
            *(p.name for p in sorted(lci.glob('*.c')) if p.name != 'inet.c'), str(cwd_obj), cwd=lci)
        shutil.copyfile(bc / 'bc' / 'bc', work / 'bc.wasm')
        shutil.copyfile(jq / 'jq', work / 'jq.wasm')
        with (PORT / 'sed.patch').open('rb') as patch:
            run('patch', '-p1', cwd=sed, stdin=patch)
        # Gnulib's Unix stdint probe is not appropriate for wasi-libc. Retain the
        # native type limits while letting gnulib supply any missing WIDTH macros.
        run('./configure', HOST, '--disable-nls', '--disable-i18n', '--without-selinux',
            '--disable-acl', '--disable-dependency-tracking', cwd=sed, overrides={
                'gl_cv_header_working_stdint_h': 'yes', 'CPPFLAGS': CLOCKS,
                'LIBS': '-lwasi-emulated-process-clocks', 'LDFLAGS': ' '.join(LINK + [str(cwd_obj)]),
            })
        run(*make, 'sed/sed', cwd=sed)
        shutil.copyfile(sed / 'sed' / 'sed', work / 'sed.wasm')

        notices = work / 'notices'
        notices.mkdir()
        for name, license in {
            'bc.txt': bc / 'COPYING', 'bc-lib.txt': bc / 'COPYING.LIB', 'bracmat.txt': bracmat / 'LICENSE',
            'jq.txt': jq / 'COPYING', 'oniguruma.txt': jq / 'vendor' / 'oniguruma' / 'COPYING',
            'lolcode.txt': lci / 'COPYING', 'sed.txt': sed / 'COPYING',
            'wasi-cloudlibc.txt': libc / 'libc-bottom-half' / 'cloudlibc' / 'LICENSE',
            'wasi-musl.txt': libc / 'libc-top-half' / 'musl' / 'COPYRIGHT',
            **{'wasi-' + p.name: p for p in libc.glob('LICENSE*') if p.is_file()},
        }.items():
            shutil.copyfile(license, notices / name)
        # Provide equivalent access to the corresponding GPL source and port files.
        source = work / 'source'
        source.mkdir()
        for archive in (bc_archive, bracmat_archive, lci_archive, sed_archive, libc_archive):
            shutil.copyfile(archive, source / archive.name)
        for p in (PORT / 'cwd.c', PORT / 'lci.patch', PORT / 'sed.patch', PORT / 'README.md',
                  Path(__file__), FRONTEND / 'scripts' / 'stage-native.py'):
            shutil.copyfile(p, source / p.name)
        for directory in (notices, source):
            target = destination / directory.name
            target.mkdir(exist_ok=True)
            for path in directory.iterdir():
                path.replace(target / path.name)
        for id_ in CATALOG:
            asset = work / f'{id_}.wasm'
            print(f'Staged {asset.name} ({asset.stat().st_size} bytes, sha256:{digest(asset)})')
            asset.replace(destination / asset.name)
    return {id_: {'worker': 'wasi-cli', 'options': True} for id_ in CATALOG}


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('destination', nargs='?', help='Override the asset directory')
    stage(parser.parse_args().destination)
