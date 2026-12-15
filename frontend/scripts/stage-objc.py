"""Stage pinned browser GCC Objective-C/Objective-C++ from an existing staged G++ support leaf."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import shutil
import tempfile

FRONTEND = Path(__file__).resolve().parents[1]
RECIPE = FRONTEND / 'wasm/objc'
PROFILES = {name: {'worker': 'objc-wasi', 'options': True}
            for name in ('objective_c_gcc', 'objective_cplusplus_gcc')}


def copy_verified(source, destination, expected):
    shutil.copyfile(source, destination)
    with destination.open('rb') as stream:
        observed = hashlib.file_digest(stream, 'sha256').hexdigest()
    if observed != expected:
        raise ValueError(f'Objective-C source/asset checksum mismatch: {source}')


def prebuilt_root():
    value = os.getenv('ATO_WASM_PREBUILT_ROOT')
    if not value:
        raise ValueError('Set ATO_WASM_PREBUILT_ROOT to an external directory containing objc/')
    root = Path(value).expanduser().resolve() / 'objc'
    root = root.resolve()
    if root.is_relative_to(FRONTEND.parent) or not root.is_dir():
        raise ValueError(f'Expected an existing objc input directory outside the checkout: {root}')
    return root


def stage(destination=None, support=None):
    inputs = prebuilt_root()
    dest = Path(destination or FRONTEND / 'public/wasm/assets/objc').resolve()
    supporting = Path(support or dest.parent / 'gxx').resolve()
    if dest == supporting or dest in supporting.parents or supporting in dest.parents:
        raise ValueError('The support and Objective-C asset leaves must be distinct')
    lock = json.loads((RECIPE / 'lock.json').read_text())
    dest.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=dest) as tmp:
        work = Path(tmp)
        dependencies = lock['support'] | {n: spec['sha256'] for n, spec in lock['source'].items()}
        for name, digest in dependencies.items():
            target = ('support-' + name) if name in ('README.md', 'LICENSES.txt') else name
            copy_verified(supporting / name, work / target, digest)
        for name, digest in lock['local'].items():
            copy_verified(inputs / name, work / name, digest)
        for name in ('README.md', 'LICENSES.txt', 'lock.json', 'build-notes.md',
                     'wasm-typed-nil.patch', 'wasm-libobjc.patch', 'wasm-class-markers.patch',
                     'dispatch.m', 'named-dispatch.m', 'superclass-base.m', 'superclass-main.m'):
            shutil.copyfile(RECIPE / name, work / name)
        shutil.copyfile(__file__, work / 'stage-objc.py')
        for path in work.iterdir():
            path.replace(dest / path.name)
    return {name: dict(profile) for name, profile in PROFILES.items()}


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('destination', nargs='?')
    parser.add_argument('--support', help='Output leaf of stage-gxx.py; defaults to public/wasm/assets/gxx')
    args = parser.parse_args()
    print(stage(args.destination, args.support))
