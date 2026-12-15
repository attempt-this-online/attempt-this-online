"""Stage local-only GNU Fortran workers/assets. See fortran-probe/README.md."""
import argparse
import gzip
import hashlib
import json
import os
import shutil
import tarfile
import tempfile
from pathlib import Path

FRONTEND = Path(__file__).resolve().parents[1]
RECIPE = FRONTEND / 'wasm/fortran-probe'
SOURCE_BUNDLE = 'fortran-source.tar'
RECIPE_FILES = ('README.md', 'LICENSES.txt', 'lock.json', 'wasi.patch', 'runtime.sh',
                'frontend.py', 'fc.py', 'rebuild.sh')


def digest(path):
    with path.open('rb') as f:
        return hashlib.file_digest(f, 'sha256').hexdigest()


def checked(path, expected):
    if not path.is_file() or digest(path) != expected:
        raise ValueError(f'Missing or checksum mismatch: {path}')
    return path


def add_file(archive, path, name, expected=None):
    # Hash the bytes after copying too: do not advertise a cache file that
    # changed between checksum verification and the archive write.
    with path.open('rb') as f:
        info = tarfile.TarInfo(name)
        info.size = os.fstat(f.fileno()).st_size
        info.mode = 0o755 if info.name.endswith('/fc.py') else 0o644
        if expected is not None:
            h = hashlib.sha256()

            class HashedReader:
                def read(self, size):
                    data = f.read(size)
                    h.update(data)
                    return data

            archive.addfile(info, HashedReader())
            if h.hexdigest() != expected:
                raise ValueError(f'{path} source checksum mismatch')
        else:
            archive.addfile(info, f)


def package_sources(work, pins, cache, sidecars):
    sources = {f'source/{name}': (cache / name, spec['sha256'])
               for name, spec in pins['source'].items()}
    files = {f'frontend/wasm/fortran-probe/{name}': (path, None)
             for name, path in sidecars.items()}
    files.update({rel: (FRONTEND.parent / rel, sha) for rel, sha in pins['shared'].items()})
    files.update({
        'LICENCE.txt': (FRONTEND.parent / 'LICENCE.txt', None),
        'frontend/scripts/stage-fortran.py': (Path(__file__), None),
        'languages.json': (FRONTEND.parent / 'languages.json', None),
        'frontend/wasm/fortran-probe/product-smoke.mjs': (RECIPE / 'product-smoke.mjs', None),
        'frontend/wasm/gcc/cc1-output.patch': (FRONTEND / 'wasm/gcc/cc1-output.patch', None),
    })
    with tarfile.open(work / SOURCE_BUNDLE, 'w') as archive:
        for name, (path, expected) in sorted((files | sources).items()):
            add_file(archive, path, name, expected)


def prebuilt_root():
    value = os.getenv('ATO_WASM_PREBUILT_ROOT')
    if not value:
        raise ValueError('Set ATO_WASM_PREBUILT_ROOT to an external directory containing fortran/')
    root = Path(value).expanduser().resolve() / 'fortran'
    root = root.resolve()
    if root.is_relative_to(FRONTEND.parent) or not root.is_dir():
        raise ValueError(f'Expected an existing fortran input directory outside the checkout: {root}')
    return root


def stage(destination=None):
    if os.getenv('ATO_WASM_EXPERIMENTAL') != '1':
        raise ValueError('Fortran is a local-only experimental profile (ATO_WASM_EXPERIMENTAL=1); do not redistribute this leaf.')
    inputs = prebuilt_root()
    dest = Path(destination or FRONTEND / 'public/wasm/assets/fortran').resolve()
    dest.mkdir(parents=True, exist_ok=True)
    pins = json.loads((RECIPE / 'lock.json').read_text())
    with tempfile.TemporaryDirectory(dir=dest) as tmp:
        work = Path(tmp)
        for name, digest in pins['prebuilt'].items():
            src = checked(inputs / name, digest)
            if name == 'f951.js.gz':
                with gzip.open(src, 'rb') as r, (work/'f951.js').open('wb') as w:
                    shutil.copyfileobj(r, w)
            else:
                shutil.copyfile(src, work / name)
        checked(work / 'f951.js', pins['site']['f951.js'])
        sidecars = {name: RECIPE / name for name in RECIPE_FILES}
        sidecars.update({f'notices/{p.name}': p for p in (RECIPE / 'notices').iterdir()})
        sidecars.update({f'notices/GCC-host-{p.name}.txt': p
                         for p in (FRONTEND / 'wasm/gcc/licenses').iterdir()})
        for name, path in sidecars.items():
            staged = work / name
            staged.parent.mkdir(exist_ok=True)
            shutil.copyfile(path, staged)
        shutil.copyfile(__file__, work / 'stage-fortran.py')
        cache = os.getenv('ATO_FORTRAN_SOURCE_CACHE')
        if cache:
            package_sources(work, pins, Path(cache), sidecars)
        else:
            # Never keep an old source bundle next to a different staged build.
            (dest / SOURCE_BUNDLE).unlink(missing_ok=True)
        for file in work.rglob('*'):
            if file.is_file():
                final = dest / file.relative_to(work)
                final.parent.mkdir(exist_ok=True)
                file.replace(final)
    return {'gfortran': {'worker': 'fortran-wasi', 'options': True}}


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('destination', nargs='?')
    print(stage(parser.parse_args().destination))
