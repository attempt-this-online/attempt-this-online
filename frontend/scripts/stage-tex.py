"""Build plain TeX and tex4ht (TeX Live 2024) with Emscripten 3.1.69.

Requires Python 3.11+, curl, make, a host C/C++ toolchain, bison, flex and
Emscripten 3.1.69. Set ATO_TEX_SOURCE_CACHE to reuse verified source archives.
"""

import argparse
import concurrent.futures
import gzip
import hashlib
import os
import re
import shutil
import struct
import subprocess
import tarfile
import tempfile
from pathlib import Path


FRONTEND = Path(__file__).resolve().parents[1]
SUPPORT = FRONTEND / 'wasm' / 'tex'
RELEASE = 'texlive-20240312-source'
UPSTREAM = 'https://ftp.math.utah.edu/pub/tex/historic/systems/texlive/2024/'
ENGINE_CHECKSUM = '7b6d87cf01661670fac45c93126bed97b9843139ed510f975d047ea938b6fe96'
LPPL_CHECKSUM = 'c1ae6e179a6d28bbd5c483fbacc744acc75e922d598281dc3390aab26126e163'
NOTICES = {'texlive.infra.tar.xz', 'tex4ht.source.tar.xz', 'amsfonts.doc.tar.xz',
           'ec.doc.tar.xz', 'cm.doc.tar.xz'}
WEB2C = (
    '--disable-all-pkgs --enable-web2c --enable-tex --enable-tex4htk '
    '--disable-native-texlive-build --disable-shared --disable-dependency-tracking '
    '--disable-ipc --without-x --disable-synctex --disable-tex-synctex '
    '--disable-mf --disable-mf-nowin --disable-mp --disable-pmp --disable-upmp '
    '--disable-pdftex --disable-xetex --disable-luatex --disable-luahbtex '
    '--disable-luajittex --disable-etex --disable-ptex --disable-eptex '
    '--disable-uptex --disable-euptex --disable-aleph --disable-hitex '
    '--disable-mflua --disable-mflua-nowin --disable-mfluajit --disable-mfluajit-nowin '
    '--disable-mktexfmt-default --disable-mktextfm-default --disable-mktexmf-default'
).split()
LIB_SOURCES = (
    'basechsuffix chartostring coredump eofeoln fprintreal inputint input2int '
    'openclose printversion setupvar uexit usage version zround'
).split()
GENERATED = ('tex0.c', 'texini.c', 'tex-pool.c', 'texcoerce.h', 'texd.h')


def digest(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def get(url, cache, name, sha256):
    archive = cache / name
    if not archive.is_file() or digest(archive) != sha256:
        with tempfile.TemporaryDirectory(dir=cache) as temp:
            incoming = Path(temp) / name
            subprocess.run(['curl', '--fail', '--location', '--silent', '--show-error',
                            '--proto', '=https', '--proto-redir', '=https', '--retry', '2',
                            '--max-time', '180', '--output', incoming, url], check=True)
            if digest(incoming) != sha256:
                raise RuntimeError(f'{name} checksum mismatch')
            incoming.replace(archive)
    return archive


def run(*command, cwd=None, env=None):
    return subprocess.run(command, cwd=cwd, env=env, check=True)


def configure_kpathsea(tl, build, flags, prefix=()):
    work = build / 'texk' / 'kpathsea'
    work.mkdir(parents=True)
    run(*prefix, tl / 'texk' / 'kpathsea' / 'configure', '--disable-shared',
        '--disable-dependency-tracking', '--disable-mktexfmt-default',
        '--disable-mktextfm-default', '--disable-mktexmf-default', *flags, cwd=work)
    run('make', '-j4', 'libkpathsea.la', cwd=work)
    return work


def build_host(tl, work):
    configure_kpathsea(tl, work, ())
    web = work / 'texk' / 'web2c'
    web.mkdir()
    run(tl / 'texk' / 'web2c' / 'configure', *WEB2C, cwd=web)
    run('make', '-j4', 'tex', 'ctangle', 'tie', cwd=web)
    return web


def build_wasm(tl, work, host, kpathsea, cross, compiler, dest):
    web = work / 'texk' / 'web2c'
    web.mkdir()
    # configure unconditionally requires otangle when cross-building, although
    # the Aleph/XeTeX engines (the only consumers) are disabled.
    env = dict(os.environ, PATH=f'{host}:{os.environ["PATH"]}', OTANGLE='/bin/false')
    run('emconfigure', tl / 'texk' / 'web2c' / 'configure', *WEB2C, *cross, cwd=web, env=env)
    for name in GENERATED:
        shutil.copyfile(host / name, web / name)
    tlk = tl / 'texk'
    websrc = tlk / 'web2c'
    includes = [f'-I{work / "texk"}', f'-I{tlk}']
    common = [
        kpathsea / '.libs' / 'libkpathsea.a', SUPPORT / 'no-process.c', '-O2',
        '-Wl,--wrap=system,--wrap=popen',
        '-sENVIRONMENT=worker', '-sMODULARIZE=1', '-sDYNAMIC_EXECUTION=0', '-sEXIT_RUNTIME=1',
        '-sALLOW_MEMORY_GROWTH=1', '-sMAXIMUM_MEMORY=134217728', '-sSTACK_SIZE=1048576',
        '-sSTACK_OVERFLOW_CHECK=2', '-sEXPORTED_RUNTIME_METHODS=FS,ENV,callMain',
        '-sINCOMING_MODULE_JS_API=locateFile,noInitialRun,noFSInit,onExit,thisProgram,preRun',
    ]
    run(compiler, *includes, '-DHAVE_CONFIG_H', f'-I{web / "w2c"}', f'-I{web}', f'-I{websrc}',
        '-Wno-deprecated-non-prototype', '-Wno-parentheses-equality',
        *(web / name for name in GENERATED if name.endswith('.c')), websrc / 'texextra.c',
        *(websrc / 'lib' / f'{name}.c' for name in LIB_SOURCES), *common,
        '-sEXPORT_NAME=createAtoTex', '-o', dest / 'tex-engine.js')
    run(compiler, *includes, '-include', kpathsea / 'c-auto.h', '-DKPATHSEA', '-DUNIX',
        '-Wno-deprecated-non-prototype', '-Wno-parentheses-equality', tlk / 'tex4htk' / 'tex4ht.c',
        *common, '-sEXPORT_NAME=createAtoTex4ht', '-o', dest / 'tex4ht-engine.js')


def install_tree(archives, tree):
    tree.mkdir()
    for package in archives:
        if package.name in NOTICES:
            continue
        with tarfile.open(package, 'r:xz') as tar:
            for member in tar:
                relative = member.name.removeprefix('texmf-dist/')
                # No PK outline/rendering, dvips, or installation tools: the
                # runner never invokes a DVI renderer (it only uses TFM metrics).
                if member.isfile() and relative.startswith(('tex/', 'tex4ht/', 'web2c/', 'fonts/tfm/')):
                    member.name = relative
                    tar.extract(member, tree, filter='data')


def generate_tree(host, tree, target):
    # TeX's portable format dump comes from the same Web2C sources, not a
    # host-installed TeX version. Knuth TeX does not honor SOURCE_DATE_EPOCH.
    env = dict(os.environ, TZ='UTC', TEXMFCNF=str(tree / 'web2c'), TEXMF=str(tree),
               TEXMFDIST=str(tree), TEXMFVAR=str(tree))
    run(host / 'tex', '-ini', '-jobname=tex', '-interaction=nonstopmode', 'tex.ini',
        cwd=tree / 'web2c', env=env)
    (tree / 'web2c' / 'tex.log').unlink()
    with target.open('wb') as stream, gzip.GzipFile(filename='', mode='wb', mtime=0, fileobj=stream) as packed:
        for path in sorted(tree.rglob('*')):
            if path.is_file():
                name = path.relative_to(tree).as_posix().encode()
                content = path.read_bytes()
                packed.write(struct.pack('<II', len(name), len(content)))
                packed.write(name)
                packed.write(content)


def notices(dest, source, archives, lppl):
    # All source/notice archives are ordinary same-origin downloads, never
    # fetched by the worker. Include its corresponding source and build recipe.
    compliance = dest / 'source'
    compliance.mkdir()
    for archive in [source, lppl, *archives, Path(__file__), SUPPORT / 'packages.sha256',
                    SUPPORT / 'no-process.c', SUPPORT / 'README.md', FRONTEND.parent / 'LICENCE.txt',
                    FRONTEND / 'public' / 'wasm' / 'tex.js']:
        shutil.copyfile(archive, compliance / archive.name)
    with tarfile.open(compliance / 'texlive.infra.tar.xz') as tar:
        for name in ('LICENSE.CTAN', 'LICENSE.TL'):
            tar.extract(name, dest, filter='data')
    shutil.copyfile(SUPPORT / 'README.md', dest / 'NOTICE.md')


def stage(destination=None):
    destination = Path(destination or FRONTEND / 'public' / 'wasm' / 'assets' / 'tex').resolve()
    compiler = os.environ.get('EMCC', 'emcc')
    version = subprocess.run([compiler, '--version'], check=True, capture_output=True, text=True).stdout
    if not re.search(r'\b3\.1\.69\b', version.splitlines()[0]):
        raise RuntimeError(f'Expected Emscripten 3.1.69, got: {version}')
    cache = Path(os.environ.get('ATO_TEX_SOURCE_CACHE', FRONTEND / '.next' / 'cache' / 'ato-tex')).resolve()
    cache.mkdir(parents=True, exist_ok=True)
    destination.mkdir(parents=True, exist_ok=True)
    checksums = [line.split() for line in (SUPPORT / 'packages.sha256').read_text().splitlines()]
    with (tempfile.TemporaryDirectory(prefix='build-', dir=destination) as tmp,
          concurrent.futures.ThreadPoolExecutor(max_workers=4) as pool):
        work = Path(tmp)
        fetching = [pool.submit(get, UPSTREAM + 'tlnet-final/archive/' + name, cache, name, sha256)
                    for sha256, name in checksums]
        engine = get(UPSTREAM + RELEASE + '.tar.xz', cache, RELEASE + '.tar.xz', ENGINE_CHECKSUM)
        lppl = get('https://www.latex-project.org/lppl/lppl-1-3c.txt', cache, 'lppl-1-3c.txt', LPPL_CHECKSUM)
        with tarfile.open(engine, 'r:xz') as tar:
            tar.extractall(work, filter='data')
        tl = work / RELEASE
        target = work / 'target'
        result = work / 'result'
        result.mkdir()
        triple = subprocess.check_output([tl / 'build-aux' / 'config.guess'], text=True).strip()
        cross = ('--host=wasm32-unknown-emscripten', '--build=' + triple,
                 'ac_cv_func_fork=no', 'ac_cv_func_vfork=no')
        host_job = pool.submit(build_host, tl, work / 'host')
        wasm_job = pool.submit(configure_kpathsea, tl, target, cross, ('emconfigure',))
        archives = [future.result() for future in fetching]
        tree = work / 'texmf'
        install_tree(archives, tree)
        host = host_job.result()
        tree_job = pool.submit(generate_tree, host, tree, result / 'texmf.data.gz')
        build_wasm(tl, target, host, wasm_job.result(), cross, compiler, result)
        tree_job.result()
        notices(result, engine, archives, lppl)
        # Publish only after every build step and license copy has succeeded.
        for path in sorted(result.rglob('*')):
            if path.is_file():
                asset = destination / path.relative_to(result)
                asset.parent.mkdir(parents=True, exist_ok=True)
                print(f'Staged {asset.relative_to(destination)} ({path.stat().st_size} bytes, sha256:{digest(path)})')
                path.replace(asset)
    return {'tex': {'worker': 'tex', 'options': True}}


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('destination', nargs='?', help='Override the asset directory')
    stage(parser.parse_args().destination)
