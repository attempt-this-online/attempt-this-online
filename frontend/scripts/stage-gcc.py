"""Stage the pinned GCC C frontend and its complete corresponding source. No native execution at runtime."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import runpy
import shutil
import subprocess
import tarfile
import tempfile

FRONTEND = Path(__file__).resolve().parents[1]
RECIPE = FRONTEND / 'wasm/gcc'


def digest(path):
    with path.open('rb') as f:
        return hashlib.file_digest(f, 'sha256').hexdigest()


def prebuilt_root():
    value = os.getenv('ATO_WASM_PREBUILT_ROOT')
    if not value:
        raise ValueError('Set ATO_WASM_PREBUILT_ROOT to an external directory containing gcc/')
    root = Path(value).expanduser().resolve() / 'gcc'
    root = root.resolve()
    if root.is_relative_to(FRONTEND.parent) or not root.is_dir():
        raise ValueError(f'Expected an existing gcc input directory outside the checkout: {root}')
    return root


def stage(destination=None):
    inputs = prebuilt_root()
    dest = Path(destination or FRONTEND / 'public/wasm/assets/gcc').resolve()
    dest.mkdir(parents=True, exist_ok=True)
    cache = Path(os.environ.get('ATO_GCC_SOURCE_CACHE', FRONTEND / '.next/cache/ato-gcc'))
    cache.mkdir(parents=True, exist_ok=True)
    lock = json.loads((RECIPE / 'lock.json').read_text())
    with tempfile.TemporaryDirectory(dir=dest) as tmp:
        work = Path(tmp)
        for name, sha in lock['prebuilt'].items():
            src = inputs / name
            if digest(src) != sha:
                raise RuntimeError(f'{name} checksum mismatch')
            shutil.copyfile(src, work / name)
        for name, spec in lock['source'].items():
            archive = cache / name
            if not archive.is_file() or digest(archive) != spec['sha256']:
                with tempfile.TemporaryDirectory(dir=cache) as download:
                    incoming = Path(download) / name
                    subprocess.run(['curl', '--fail', '--location', '--silent', '--show-error',
                                    '--proto', '=https', '--proto-redir', '=https', '--max-time', '180',
                                    '--output', str(incoming), spec['url']], check=True)
                    if digest(incoming) != spec['sha256']:
                        raise RuntimeError(f'{name} source checksum mismatch')
                    incoming.replace(archive)
            shutil.copyfile(archive, work / name)
        # Same locked upstream archive as the Clang ID. Only LLD and target libraries/headers are used.
        clang = runpy.run_path(str(FRONTEND / 'scripts/stage-clang.py'))
        ccache = Path(os.environ.get('ATO_CLANG_SOURCE_CACHE', FRONTEND / '.next/cache/ato-clang'))
        with tarfile.open(clang['download'](ccache), 'r:gz') as package:
            for name in ('lld.wasm.gz', 'sysroot.tar.gz'):
                with package.extractfile(clang['UPSTREAM_BIN'] + name) as f, (work / name).open('wb') as out:
                    shutil.copyfileobj(f, out)
                if digest(work / name) != clang['ASSETS'][name]:
                    raise RuntimeError(f'{name} checksum mismatch')
        clang['pack_sysroot'](work / 'sysroot.tar.gz', work)
        (work / 'sysroot.tar.gz').unlink()
        for name in ('README.md', 'cc1-output.patch', 'probe.sh', 'probe-fixture.py', 'probe-cc1-host.sh',
                     'relink-large.sh', 'rebuild-assets.py', 'sources.sha256', 'lock.json'):
            shutil.copyfile(RECIPE / name, work / name)
        shutil.copyfile(__file__, work / 'stage-gcc.py')
        shutil.copyfile(FRONTEND / 'scripts/stage-clang.py', work / 'stage-clang.py')
        shutil.copyfile(FRONTEND / 'wasm/clang/LICENSES.txt', work / 'LLD-SYSROOT-LICENSES.txt')
        shutil.copyfile(RECIPE / 'LICENSES.txt', work / 'LICENSES.txt')
        for p in (RECIPE / 'licenses').iterdir():
            shutil.copyfile(p, work / ('license-' + p.name + '.txt'))
        for p in work.iterdir():
            p.replace(dest / p.name)
    return {'c_gcc': {'worker': 'gcc-wasi', 'options': True}}


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('destination', nargs='?')
    print(stage(parser.parse_args().destination))
