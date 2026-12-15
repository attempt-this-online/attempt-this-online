"""Cross-build pinned Zig 0.14.1 for the ATO browser WASI target.

Usage: python3 frontend/scripts/stage-zig.py [destination]
Linux x86_64/aarch64 build host; requires Python 3.12+ and curl.
ATO_ZIG_SOURCE_CACHE can point to an offline cache of the official tarballs.
"""
import argparse
import gzip
import hashlib
import json
import os
import platform
import shutil
import struct
import subprocess
import tarfile
import tempfile
from pathlib import Path


FRONTEND = Path(__file__).resolve().parents[1]
VERSION = '0.14.1'
# Published by https://ziglang.org/download/index.json for 0.14.1.
SOURCE_SHA = '237f8abcc8c3fd68c70c66cdbf63dce4fb5ad4a2e6225ac925e3d5b4c388f203'
BOOTSTRAP_SHA = {
    'x86_64': '24aeeec8af16c381934a6cd7d95c807a8cb2cf7df9fa40d359aa884195c4716c',
    'aarch64': 'f7a654acc967864f7a050ddacfaa778c7504a0eca8d2b678839c21eea47c992b',
}


def digest(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def extract(cache, work, name, sha256):
    archive = cache / f'{name}.tar.xz'
    if not archive.is_file() or digest(archive) != sha256:
        cache.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(dir=cache) as tmp:
            incoming = Path(tmp) / archive.name
            subprocess.run(['curl', '--fail', '--location', '--silent', '--show-error',
                            '--proto', '=https', '--proto-redir', '=https', '--max-time', '180',
                            '--output', incoming,
                            f'https://ziglang.org/download/{VERSION}/{archive.name}'], check=True)
            if digest(incoming) != sha256:
                raise RuntimeError(f'{archive.name} checksum mismatch')
            incoming.replace(archive)
    with tarfile.open(archive, 'r:xz') as source:
        source.extractall(work, filter='data')
    return work / name


def gzip_to(path):
    return gzip.GzipFile(filename='', fileobj=path, mode='wb', compresslevel=6, mtime=0)


def pack_lib(library, target):
    paths = sorted([*library.joinpath('std').rglob('*'), *library.joinpath('compiler_rt').rglob('*'),
                    library / 'compiler_rt.zig', library / 'c.zig', library / 'ubsan_rt.zig'])
    paths = [path for path in paths if path.is_file()]
    rows = [('/lib/' + path.relative_to(library).as_posix(), path.stat().st_size) for path in paths]
    index = json.dumps(rows, separators=(',', ':')).encode('utf-8')
    with target.open('wb') as out, gzip_to(out) as compressed:
        compressed.write(struct.pack('<I', len(index)))
        compressed.write(index)
        for path in paths:
            with path.open('rb') as source:
                shutil.copyfileobj(source, compressed)


def replace_once(path, before, after):
    source = path.read_text(encoding='utf-8')
    if source.count(before) != 1:
        raise RuntimeError(f'Could not apply the Zig WASI patch to {path}')
    path.write_text(source.replace(before, after), encoding='utf-8')


def build_wasi(zig, source, work):
    # WASI has no self executable path or child processes. ATO starts the compiled
    # guest Wasm in a separate WASI environment instead of letting zig run spawn it.
    replace_once(source / 'src' / 'main.zig', '    if (switch (arg_mode) {\n        .run => true,',
                 '    if (process.can_spawn and switch (arg_mode) {\n        .run => true,')
    replace_once(source / 'src' / 'main.zig', '    switch (listen) {\n        .none => {},',
                 '    if (process.can_spawn) switch (listen) {\n        .none => {},')
    dispatch_end = '            return cleanExit();\n        },\n    }'
    after_dispatch = '\n\n    {\n        const root_prog_node'
    unavailable = ' else if (listen != .none) fatal("listen commands are unavailable on WASI", .{});'
    replace_once(source / 'src' / 'main.zig', dispatch_end + after_dispatch,
                 dispatch_end + unavailable + after_dispatch)
    # No later Zig process can reuse this Worker's AST cache. Skipping its
    # payload writes keeps the compiler within the existing 32 MiB VFS cap.
    ast_cache = source / 'src' / 'Zcu' / 'PerThread.zig'
    for routine in ('saveZirCache', 'saveZoirCache'):
        replace_once(ast_cache, f'                Zcu.{routine}(',
                     f'                if (builtin.os.tag != .wasi) Zcu.{routine}(')
    replace_once(source / 'build.zig', '    exe.stack_size = stack_size;',
                 '    exe.stack_size = stack_size;\n    exe.max_memory = 256 << 20;')
    subprocess.run([zig, 'build', '-j2', '-Dtarget=wasm32-wasi', '-Doptimize=ReleaseSmall',
                    '-Ddev=wasm', '-Dno-lib=true', '-Dno-langref=true', '-Dstrip=true',
                    f'-Dversion-string={VERSION}', '--prefix', work / 'install',
                    '--cache-dir', work / 'cache', '--global-cache-dir', work / 'global-cache'],
                   cwd=source, env={'PATH': os.defpath, 'HOME': str(work)}, check=True, timeout=600)
    binary = work / 'install' / 'bin' / 'zig.wasm'
    if not binary.is_file():
        binary = binary.with_suffix('')
    with binary.open('rb') as data, (work / 'zig.wasm.gz').open('wb') as out, gzip_to(out) as compressed:
        if data.read(8) != b'\0asm\x01\0\0\0':
            raise RuntimeError('Zig build did not produce WASM')
        data.seek(0)
        shutil.copyfileobj(data, compressed)


def stage(destination=None):
    destination = Path(destination or FRONTEND / 'public' / 'wasm' / 'assets' / 'zig').resolve()
    cache = Path(os.environ.get('ATO_ZIG_SOURCE_CACHE', FRONTEND / '.next' / 'cache' / 'ato-zig'))
    arch = platform.machine()
    if platform.system() != 'Linux' or arch not in BOOTSTRAP_SHA:
        raise RuntimeError('The Zig browser stage requires a Linux x86_64 or aarch64 build host')
    destination.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix='zig-stage-') as tmp:
        work = Path(tmp)
        source = extract(cache, work, f'zig-{VERSION}', SOURCE_SHA)
        native = extract(cache, work, f'zig-{arch}-linux-{VERSION}', BOOTSTRAP_SHA[arch])
        build_wasi(native / 'zig', source, work)
        # Zig's default WASI CWD is fd 3; ATO keeps its VFS root on fd 3
        # and mounts the runner's /ATO/context as the second preopen, fd 4.
        replace_once(source / 'lib' / 'std' / 'fs.zig',
                     '    // Expect the first preopen to be current working directory.\n    return 3;',
                     '    // ATO mounts /ATO/context on fd 4.\n    return 4;')
        pack_lib(source / 'lib', work / 'lib.pack.gz')
        shutil.copyfile(source / 'LICENSE', work / 'LICENSE.txt')
        # Preparing files alongside their final names keeps copies atomic even
        # where Python's temporary directory is on a different filesystem.
        with tempfile.TemporaryDirectory(dir=destination) as incoming:
            for name in ('zig.wasm.gz', 'lib.pack.gz', 'LICENSE.txt'):
                asset = work / name
                print(f'Staged zig/{name} ({asset.stat().st_size} bytes, sha256:{digest(asset)})')
                copied = Path(incoming) / name
                shutil.copyfile(asset, copied)
                copied.replace(destination / name)
    return {'zig': {'worker': 'zig-wasi', 'options': True}}


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('destination', nargs='?', help='Override the asset directory')
    stage(parser.parse_args().destination)
