"""Trusted Linux builder and optional pre-adaptation KiCS2 3.4.0 handoff."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import shutil
import stat
import subprocess
import tempfile
import time

ARCHIVE = 'f5360525d09240d21d710018e3d9627d15fa605b892d7b8b6ffaa783365d3285'
COMPILER = 'd32935bf88dde9c8357c3cb7111612751dd670da1f28bf8f07e4d4ba35b88433'
# Canonical paths, lengths and file digests from the original native invocation.
# See README.md for provenance, independent regeneration and review requirements.
MANIFEST = 'b4050f4425905da1f27fda1ae6034b1de459fb6afa80b4e393ce5af4e4e8675d'
MANIFEST_BYTES = 61588
PAYLOAD_BYTES = 32254210
TARGET = 'KiCS2.Compile'
VERBOSITY = '-v0'


def require(ok, message):
    if not ok:
        raise ValueError('KiCS2 bootstrap: ' + message)


def digest(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def receipt():
    return (json.dumps({
        'format': 'kics2-3.4.0-linux-x86_64-regular-files-v1',
        'archive_sha256': ARCHIVE, 'kics2c_sha256': COMPILER,
        'manifest_sha256': MANIFEST, 'generated': 414, 'new': 246,
        'recipe': ['overlay lib-trunk/src onto lib', 'cwd=src', 'KICS2HOME=kc',
                   'bin/.local/kics2c', VERBOSITY, '-ilib:sorted(.cpm/packages/*/src)', TARGET],
        'phase': 'before adapt.py; wasm32-wasi-ghc 9.14.0.20251101',
    }, sort_keys=True) + '\n').encode()


def native(k, paths):
    includes = ':'.join(map(str, [k / 'lib', *paths]))
    subprocess.run([k / 'bin/.local/kics2c', VERBOSITY, '-i' + includes, TARGET],
                   cwd=k / 'src', env=os.environ | {'KICS2HOME': str(k), 'HOME': str(k.parent)},
                   check=True)


def manifest(raw):
    # Authenticate before parsing: not even paths or lengths come from unpinned data.
    require(len(raw) == MANIFEST_BYTES and hashlib.sha256(raw).hexdigest() == MANIFEST,
            'wrong generated manifest')
    entries = json.loads(raw)
    require(len(entries) == 414, 'incomplete manifest')
    return entries


def regular(path, size):
    info = path.lstat()
    require(stat.S_ISREG(info.st_mode) and info.st_nlink == 1 and info.st_size == size,
            f'expected a single regular file of {size} bytes: {path}')
    data = path.read_bytes()
    require(len(data) == size, f'length changed: {path}')
    return data


def leaf(k, name):
    path = k / name
    require(path.is_relative_to(k) and path.resolve() == path, f'not a plain path: {name}')
    return path


def verify(k, entries):
    for name, (size, sha) in entries.items():
        data = regular(leaf(k, name), size)
        require(hashlib.sha256(data).hexdigest() == sha, f'wrong file: {name}')


def export(k, raw, output):
    entries = manifest(raw)
    require(digest(k / 'bin/.local/kics2c') == COMPILER, 'wrong compiler')
    verify(k, entries)
    with output.open('xb') as stream:
        stream.write(receipt())
        stream.write(raw)
        for name in sorted(entries):
            if not name.startswith('.cpm/'):
                stream.write((k / name).read_bytes())


def install(k, bundle, archive_sha):
    require(archive_sha == ARCHIVE and digest(k / 'bin/.local/kics2c') == COMPILER,
            'incompatible archive or compiler')
    header = receipt()
    offset = len(header) + MANIFEST_BYTES
    data = regular(bundle, offset + PAYLOAD_BYTES)
    require(data.startswith(header), 'incompatible receipt')
    entries = manifest(data[len(header):offset])
    pending = {}
    for name in sorted(entries):
        size, sha = entries[name]
        dest = leaf(k, name)
        if name.startswith('.cpm/'):
            part = regular(dest, size)  # shipped by the release, never replace
        else:
            require(not dest.exists(), f'would overwrite {name}')
            part = memoryview(data)[offset:offset + size]
            offset += size
            pending[dest] = part
        require(hashlib.sha256(part).hexdigest() == sha, f'wrong file: {name}')
    require(len(pending) == 246 and offset == len(data), 'unexpected payload')
    for dest, part in pending.items():
        dest.parent.mkdir(parents=True, exist_ok=True)
        with dest.open('xb') as stream:
            stream.write(part)
    verify(k, entries)


def select(frontend):
    value = os.environ.get('ATO_KICS_BOOTSTRAP')
    if value is None:
        return None
    require(os.environ.get('ATO_WASM_EXPERIMENTAL') == '1', 'explicit experimental opt-in required')
    path = Path(value)
    require(path.is_absolute() and path.resolve(strict=True) == path and
            not path.is_relative_to(frontend.resolve().parent), 'expected external plain absolute path')
    return path


def build(archive, output):
    require(digest(archive) == ARCHIVE, 'wrong upstream release')
    with tempfile.TemporaryDirectory() as tmp:
        k = Path(tmp).resolve() / 'kc'
        k.mkdir()
        subprocess.run(['tar', '-xf', archive, '-C', k, '--strip-components=1',
                        '--no-same-owner'], check=True)
        shutil.copytree(k / 'lib-trunk/src', k / 'lib', dirs_exist_ok=True)
        paths = [p / 'src' for p in sorted((k / '.cpm/packages').iterdir())]
        start = time.time_ns()
        native(k, paths)
        generated = {p.relative_to(k).as_posix(): [p.stat().st_size, digest(p)]
                     for p in k.rglob('*') if not p.is_symlink() and p.is_file()
                     and p.stat().st_mtime_ns > start}
        raw = json.dumps(generated, sort_keys=True, indent=1).encode()
        export(k, raw, output)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('archive', type=Path)
    parser.add_argument('output', type=Path)
    args = parser.parse_args()
    build(args.archive, args.output)
