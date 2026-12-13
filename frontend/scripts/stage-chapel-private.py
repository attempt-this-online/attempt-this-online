"""Stage the pinned Chapel preview for an explicitly marked private export."""

import argparse
import base64
from contextlib import contextmanager
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import tempfile

ROOT = Path(__file__).resolve().parents[2]
PROFILE = ROOT / 'frontend/wasm/chapel-private'
MARKER = b'ATO private build; do not deploy\n'
DATA = 'compiler/emit-gate.data'
PACKAGE = 'compiler/package.js'
EXPECTED_INPUTS = frozenset({
    'args.json', 'binaryen.mjs', 'clang.wasm.gz', 'lld.wasm.gz',
    'headers.pack.gz', 'libraries.pack.gz', 'runtime-glue.js',
    'compiler/emit-gate.js', 'compiler/emit-gate.wasm', DATA,
})
OWNER_SOURCES = ('host.mjs', 'local-worker.js', 'package-hook.js')
HOOK = b"Module['getPreloadedPackage'](REMOTE_PACKAGE_NAME, REMOTE_PACKAGE_SIZE)"
CHUNK = 256 * 1024
PACKAGE_CHUNK = 49152  # Multiple of 3; matches the reviewed browser overlay.
SOURCE_LIMIT = 256 * 1024
ASSET_LIMIT = 32 * 1024 * 1024
DIR_FLAGS = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
FILE_FLAGS = os.O_RDONLY | os.O_NONBLOCK | os.O_NOFOLLOW


def canonical_absolute(value, label):
    path = Path(value)
    if path.anchor != '/' or '..' in path.parts or str(path) != value:
        raise ValueError(f'{label} must be an absolute path without aliases or traversal')
    return path


@contextmanager
def directory(parts, *, parent=None):
    """Walk pinned names via directory descriptors, never through symlinks."""
    fd = os.open('/', DIR_FLAGS) if parent is None else os.dup(parent)
    try:
        for part in parts:
            child = os.open(part, DIR_FLAGS, dir_fd=fd)
            os.close(fd)
            fd = child
        yield fd
    finally:
        os.close(fd)


@contextmanager
def regular(parent, name):
    *parts, leaf = name.split('/')
    with directory(parts, parent=parent) as dir_fd:
        if not stat.S_ISREG(os.stat(leaf, dir_fd=dir_fd, follow_symlinks=False).st_mode):
            raise ValueError(f'Not a regular Chapel input: {name}')
        fd = os.open(leaf, FILE_FLAGS, dir_fd=dir_fd)
        with os.fdopen(fd, 'rb') as stream:
            if not stat.S_ISREG(os.fstat(stream.fileno()).st_mode):
                raise ValueError(f'Not a regular Chapel input: {name}')
            yield stream


def bounded_source(parent, name, limit=SOURCE_LIMIT):
    with regular(parent, name) as stream:
        data = stream.read(limit + 1)
    if not data or len(data) > limit:
        raise ValueError(f'Empty or oversized Chapel source: {name}')
    return data


def require_private():
    profiles = {x.strip() for x in os.getenv('ATO_WASM_PORTS', '').split(',')}
    if (os.getenv('ATO_WASM_EXPERIMENTAL') != '1' or os.getenv('ATO_CHAPEL_LOCAL_USE') != '1'
            or 'chapel-private' not in profiles or os.getenv('ATO_PRIVATE_BUILD_ROOT') != str(ROOT)):
        raise ValueError('Chapel requires explicit local use in a marked private build (see chapel-private/README.md)')
    try:
        with directory(ROOT.parts[1:]) as root:
            marker = bounded_source(root, '.ato-private-build', len(MARKER))
    except (OSError, ValueError) as exc:
        raise ValueError('Chapel requires an exact regular private build marker') from exc
    if marker != MARKER:
        raise ValueError('Chapel requires an exact regular private build marker')


def unique_fields(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError(f'Duplicate Chapel lock key: {key}')
        result[key] = value
    return result


def validate_lock(lock):
    if (not isinstance(lock, dict)
            or set(lock) != {'profile', 'release_ready', 'inputs', 'generated_package', 'wasi_host'}
            or not isinstance(lock['profile'], str) or lock['release_ready'] is not False
            or not isinstance(lock['inputs'], dict) or set(lock['inputs']) != EXPECTED_INPUTS):
        raise ValueError('Invalid private Chapel lock or input layout')
    for pin in (*lock['inputs'].values(), lock['generated_package'], lock['wasi_host']):
        if (not isinstance(pin, dict) or set(pin) != {'size', 'sha256'}
                or type(pin['size']) is not int or not 1 <= pin['size'] <= ASSET_LIMIT
                or not isinstance(pin['sha256'], str) or not re.fullmatch('[a-f0-9]{64}', pin['sha256'])):
            raise ValueError('Invalid Chapel asset size or SHA-256 pin')


def verified_chunks(stream, pin, name, chunk=CHUNK):
    """Hash the actual bytes handed to the copier or generator, exactly once."""
    remaining = pin['size']
    digest = hashlib.sha256()
    if os.fstat(stream.fileno()).st_size != remaining:
        raise ValueError(f'Chapel input size mismatch: {name}')
    while remaining:
        expected = min(remaining, chunk)
        body = stream.read(expected)
        if len(body) != expected:
            raise ValueError(f'Truncated Chapel input: {name}')
        remaining -= len(body)
        digest.update(body)
        yield body
    if stream.read(1) or digest.hexdigest() != pin['sha256']:
        raise ValueError(f'Chapel input size/SHA-256 mismatch: {name}')


def package_parts(chunks):
    """Portable deterministic Emscripten preload representation (no paths or URLs)."""
    yield b"Object.defineProperty(self, 'chapelPackageChunks', {value: Object.freeze(["
    for i, body in enumerate(chunks):
        yield (b',"' if i else b'"') + base64.b64encode(body) + b'"'
    yield b'])});\n'


def generate_package(source, output, source_pin, output_pin):
    size = 0
    digest = hashlib.sha256()
    for part in package_parts(verified_chunks(source, source_pin, DATA, PACKAGE_CHUNK)):
        size += len(part)
        if size > output_pin['size']:
            raise ValueError('Generated Chapel package size/SHA-256 mismatch')
        digest.update(part)
        output.write(part)
    if size != output_pin['size'] or digest.hexdigest() != output_pin['sha256']:
        raise ValueError('Generated Chapel package size/SHA-256 mismatch')


def overlaps(a, b):
    return a.is_relative_to(b) or b.is_relative_to(a)


def stage(destination):
    require_private()
    cache = canonical_absolute(os.getenv('ATO_CHAPEL_INPUTS', ''), 'ATO_CHAPEL_INPUTS')
    destination = canonical_absolute(os.fspath(destination), 'Chapel stage directory')
    if overlaps(cache, ROOT) or overlaps(cache, destination):
        raise ValueError('Chapel input cache must be external and separate from the stage directory')
    with directory(destination.parent.parts[1:]) as parent:
        with directory((destination.name,), parent=parent) as dest:
            if os.listdir(dest):
                raise ValueError('Expected an empty private Chapel stage directory')
        with directory(PROFILE.parts[1:]) as profile:
            lock = json.loads(bounded_source(profile, 'assets.lock.json'), object_pairs_hook=unique_fields)
            validate_lock(lock)
            sources = {name: bounded_source(profile, name) for name in OWNER_SOURCES}
        public_wasm = ROOT / 'frontend/public/wasm'
        with directory(public_wasm.parts[1:]) as public, regular(public, 'wasi-host.js') as host:
            for _ in verified_chunks(host, lock['wasi_host'], 'wasi-host.js'):
                pass
        with directory(cache.parts[1:]) as inputs:
            if os.fstat(inputs).st_mode & 0o022:
                raise ValueError('Chapel input cache must not be group- or world-writable')
            with tempfile.TemporaryDirectory(prefix='.chapel-private-', dir=destination.parent) as temp:
                tree = Path(temp) / 'assets'
                (tree / 'compiler').mkdir(parents=True)
                for name, pin in sorted(lock['inputs'].items()):
                    target = tree / (PACKAGE if name == DATA else name)
                    with regular(inputs, name) as source, target.open('xb') as output:
                        if name == DATA:
                            generate_package(source, output, pin, lock['generated_package'])
                        else:
                            for body in verified_chunks(source, pin, name):
                                output.write(body)
                # The stock modular ABI must use exactly one synchronous package hook.
                compiler = tree / 'compiler/emit-gate.js'
                with compiler.open('rb') as stream:
                    body = stream.read(SOURCE_LIMIT + 1)
                if len(body) > SOURCE_LIMIT or body.count(HOOK) != 1:
                    raise ValueError('Wrong stock Chapel compiler package hook')
                for name, source in sources.items():
                    (tree / name).write_bytes(source)
                (tree / 'PRIVATE-NO-REDISTRIBUTION.md').write_text(
                    'Private Chapel test assets. Do not deploy or redistribute.\n', encoding='utf-8')
                os.replace(tree, destination.name, dst_dir_fd=parent)
    return {'chapel': {'worker': 'chapel-private', 'options': False, 'requiresIsolation': True}}


if __name__ == '__main__':
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument('directory', type=Path, help='existing empty private stage directory')
    args = cli.parse_args()
    try:
        print(json.dumps(stage(args.directory)))
    except (OSError, ValueError) as exc:
        cli.exit(1, f'stage-chapel-private: {exc}\n')
