"""Build the exact OCaml 5.3.0 bytecode toplevel and a browser ocamlrun.

Requires GNU make, a host C toolchain, and Debian Emscripten 3.1.69.
ATO_ML_SOURCE_CACHE optionally points to a persistent tarball cache.
"""
import argparse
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
HOST = FRONTEND / 'wasm' / 'ml'
OCAML = 'ocaml-5.3.0'
SOURCE_URL = 'https://codeload.github.com/ocaml/ocaml/tar.gz/refs/tags/5.3.0'
SOURCE_SHA256 = 'eb9eab2f21758d3cfb1e78c7f83f0b4dd6302824316aba4abee047a5a4f85029'
CONFIGURE = [
    '--prefix=/usr', '--libdir=/usr/lib/ocaml', '--disable-native-compiler',
    '--disable-shared', '--disable-ocamldoc', '--disable-ocamltest',
    '--disable-debugger', '--disable-debug-runtime', '--disable-instrumented-runtime',
    '--disable-systhreads', '--disable-unix-lib', '--without-zstd',
]


def digest(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def source_archive(cache):
    archive = cache / f'{OCAML}.tar.gz'
    if not archive.is_file() or digest(archive) != SOURCE_SHA256:
        cache.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(dir=cache) as temp:
            incoming = Path(temp) / archive.name
            subprocess.run(['curl', '--fail', '--location', '--silent', '--show-error',
                            '--proto', '=https', '--proto-redir', '=https', '--max-time', '60',
                            '--output', str(incoming), SOURCE_URL], check=True)
            if digest(incoming) != SOURCE_SHA256:
                raise RuntimeError(f'{OCAML} archive checksum mismatch')
            incoming.replace(archive)
    return archive


def extract(archive, directory):
    directory.mkdir()
    with tarfile.open(archive, 'r:gz') as source:
        source.extractall(directory, filter='data')
    return directory / OCAML


def bundle(path, toplevel, native):
    entries = {'/usr/bin/ocaml': toplevel}
    stdlib = native / 'stdlib'
    entries.update({f'/usr/lib/ocaml/{file.name}': file for file in stdlib.glob('*.cmi')})
    with path.open('wb') as stream:
        for path, file in sorted(entries.items()):
            name = path.encode('ascii')
            stream.write(struct.pack('<II', len(name), file.stat().st_size))
            stream.write(name)
            with file.open('rb') as source:
                shutil.copyfileobj(source, stream)


def stage(destination=None):
    destination = Path(destination or FRONTEND / 'public' / 'wasm' / 'assets' / 'ml').resolve()
    compiler = os.environ.get('EMCC', 'emcc')
    version = subprocess.run([compiler, '--version'], check=True, capture_output=True, text=True).stdout
    if not re.search(r'\b3\.1\.69\b', version.splitlines()[0]):
        raise RuntimeError(f'Expected Emscripten 3.1.69, got: {version}')
    notice = Path('/usr/share/doc/emscripten/copyright')
    if not notice.is_file():
        raise RuntimeError(f'Missing Emscripten distribution copyright at {notice}')
    jobs = min(8, os.cpu_count() or 1)
    make = ['make', f'-j{jobs}']
    archive = source_archive(Path(os.environ.get('ATO_ML_SOURCE_CACHE', FRONTEND / '.next' / 'cache' / 'ato-ml')))
    destination.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=destination.parent) as temp:
        work = Path(temp)
        native, wasm = (extract(archive, work / host) for host in ('native', 'wasm'))
        output = work / 'output'
        output.mkdir()

        def build(args, cwd):
            subprocess.run(args, cwd=cwd, check=True)

        build(['./configure', *CONFIGURE], native)
        build([*make, 'world'], native)
        stripped = work / 'ocaml.byte'
        build(['runtime/ocamlrun', 'tools/stripdebug', '-all', 'ocaml', str(stripped)], native)
        bundle(output / 'stdlib.bin', stripped, native)

        build(['patch', '--batch', '-p1', '-i', str(HOST / 'ocaml-emscripten.patch')], wasm)
        host_triplet = subprocess.check_output(['./build-aux/config.guess'], cwd=wasm, text=True).strip()
        build(['emconfigure', './configure', *CONFIGURE, f'--build={host_triplet}',
               '--host=wasm32-unknown-emscripten', f'CC={compiler}',
               'ac_cv_func_sigaction=no', 'ac_cv_func_system=no'], wasm)
        # Configure detects Emscripten's pthread API, but the Worker uses
        # libc's single-thread stubs. Compile without pthread TLS codegen.
        build([*make, 'CFLAGS=', 'BYTECODE_CFLAGS=-O2 -fno-strict-aliasing -fwrapv',
               'SAK_CC=cc', 'SAK_CFLAGS=-Iruntime', 'SAK_LINK=cc -o $(1) $(2)',
               'runtime/prims.o', 'runtime/libcamlrun.a'], wasm)
        build([
            compiler, '-O2', 'runtime/prims.o', 'runtime/libcamlrun.a',
            '-sENVIRONMENT=worker', '-sMODULARIZE=1', '-sEXPORT_NAME=createAtoOcaml',
            '-sDYNAMIC_EXECUTION=0', '-sEXIT_RUNTIME=1', '-sALLOW_MEMORY_GROWTH=1',
            '-sMAXIMUM_MEMORY=268435456', '-sSTACK_SIZE=4194304', '-sSTACK_OVERFLOW_CHECK=2',
            '-sEXPORTED_RUNTIME_METHODS=FS,callMain',
            '-sINCOMING_MODULE_JS_API=locateFile,noInitialRun,noFSInit,onExit,thisProgram',
            '-o', str(output / 'ocamlrun.js'),
        ], wasm)
        shutil.copyfile(native / 'LICENSE', output / 'ocaml-license.txt')
        shutil.copyfile(notice, output / 'emscripten-copyright.txt')
        for asset in sorted(output.iterdir()):
            print(f'Staged {asset.name} ({asset.stat().st_size} bytes, sha256:{digest(asset)})')
        if destination.exists():
            destination.replace(work / 'old')
        output.replace(destination)
    return {'ocaml': {'worker': 'ml-ocaml', 'options': True}}


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('destination', nargs='?', help='Override the asset directory')
    stage(parser.parse_args().destination)
