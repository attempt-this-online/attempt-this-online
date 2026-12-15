"""Stage the GCC C++ worker's compiler, matched WASI libc++ and corresponding sources."""
import argparse
import gzip
import json
import os
from pathlib import Path
import runpy
import shutil
import struct
import tarfile
import tempfile

FRONTEND = Path(__file__).resolve().parents[1]
RECIPE = FRONTEND / 'wasm/gxx'


def pack_cpp_sysroot(archive, output, c_links):
    links = set(c_links) | {'lib/wasm32-wasi/libc++.a', 'lib/wasm32-wasi/libc++abi.a'}
    with tarfile.open(archive, 'r:gz') as source:
        names = {}
        for entry in source:
            path = entry.name.removeprefix('./')
            if entry.isdir() or not (path in links or path.startswith((
                'include/c++/v1/', 'include/wasm32-wasi/', 'lib/clang/22/include/',
            ))):
                continue
            if not entry.isfile() or '..' in Path(path).parts or path in names:
                raise ValueError(f'Unsupported C++ sysroot entry: {path}')
            names[path] = entry
        if not (links | {'include/c++/v1/__config_site', 'include/c++/v1/vector'}) <= names.keys():
            raise ValueError('Incomplete C++ sysroot')
        rows = [('/' + name, names[name].size) for name in sorted(names)]
        index = json.dumps(rows, separators=(',', ':')).encode()
        with output.open('wb') as raw, gzip.GzipFile(filename='', fileobj=raw, mode='wb', mtime=0) as out:
            out.write(struct.pack('<I', len(index)) + index)
            for name, _ in rows:
                with source.extractfile(names[name[1:]]) as entry:
                    shutil.copyfileobj(entry, out)


def prebuilt_root():
    value = os.getenv('ATO_WASM_PREBUILT_ROOT')
    if not value:
        raise ValueError('Set ATO_WASM_PREBUILT_ROOT to an external directory containing gxx/')
    root = Path(value).expanduser().resolve() / 'gxx'
    root = root.resolve()
    if root.is_relative_to(FRONTEND.parent) or not root.is_dir():
        raise ValueError(f'Expected an existing gxx input directory outside the checkout: {root}')
    return root


def stage(destination=None):
    inputs = prebuilt_root()
    dest = Path(destination or FRONTEND / 'public/wasm/assets/gxx').resolve()
    dest.mkdir(parents=True, exist_ok=True)
    clang = runpy.run_path(str(FRONTEND / 'scripts/stage-clang.py'))
    gcc = runpy.run_path(str(FRONTEND / 'scripts/stage-gcc.py'))
    with tempfile.TemporaryDirectory(dir=dest) as tmp:
        work = Path(tmp)
        # Reuse the C port's exact source distributions, assembler, target headers,
        # build instructions and notices. Serve the full leaf including those sources.
        gcc['stage'](work)
        for name in ('cc1.js', 'cc1.wasm.gz'):
            (work / name).unlink()
        cache = Path(os.environ.get('ATO_CLANG_SOURCE_CACHE', FRONTEND / '.next/cache/ato-clang'))
        with tarfile.open(clang['download'](cache), 'r:gz') as package:
            name = 'sysroot.tar.gz'
            with package.extractfile(clang['UPSTREAM_BIN'] + name) as f, (work / name).open('wb') as out:
                shutil.copyfileobj(f, out)
            if gcc['digest'](work / name) != clang['ASSETS'][name]:
                raise RuntimeError('C++ sysroot checksum mismatch')
        pack_cpp_sysroot(work / name, work / 'sysroot.pack.gz', clang['LINK_INPUTS'])
        (work / name).unlink()
        for name, sha in json.loads((RECIPE / 'lock.json').read_text()).items():
            src = inputs / name
            if gcc['digest'](src) != sha:
                raise RuntimeError(f'{name} checksum mismatch')
            shutil.copyfile(src, work / name)
        for name in ('lock.json', 'README.md', 'LICENSES.txt'):
            (work / name).rename(work / ('C-' + name))
            shutil.copyfile(RECIPE / name, work / name)
        shutil.copyfile(RECIPE / 'build-cc1plus.sh', work / 'build-cc1plus.sh')
        shutil.copyfile(__file__, work / 'stage-gxx.py')
        for p in work.iterdir():
            p.replace(dest / p.name)
    return {'cplusplus_gcc': {'worker': 'gxx-wasi', 'options': True}}


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('destination', nargs='?')
    print(stage(parser.parse_args().destination))
