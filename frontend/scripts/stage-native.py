"""Build the freestanding native Brainfuck asset using pinned WASI SDK 34.0.

Run: python3 frontend/scripts/stage-native.py
Optional WASI_SDK_PATH supplies an already installed SDK (for offline builds).
Only Linux x86_64 auto-download is supported; other hosts can supply the SDK.
"""
import hashlib
import os
import platform
import shutil
import subprocess
import tarfile
import tempfile
from pathlib import Path

FRONTEND = Path(__file__).resolve().parents[1]
SDK_NAME = 'wasi-sdk-34.0-x86_64-linux'
SDK_URL = f'https://github.com/WebAssembly/wasi-sdk/releases/download/wasi-sdk-34/{SDK_NAME}.tar.gz'
SDK_SHA256 = 'b761e3a0721dbae9c09a0059e5fdb2bf917d1b4a8a7b430fb3b5aafb0984b2c4'


def digest(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def sdk():
    override = os.environ.get('WASI_SDK_PATH')
    if override:
        return Path(override).resolve()
    if platform.system() != 'Linux' or platform.machine() != 'x86_64':
        raise RuntimeError('Set WASI_SDK_PATH to WASI SDK 34.0 on this host')
    cache = FRONTEND / '.next' / 'cache' / 'ato-native'
    cache.mkdir(parents=True, exist_ok=True)
    installed = cache / SDK_NAME
    if installed.is_dir():
        return installed
    archive = cache / (SDK_NAME + '.tar.gz')
    if not archive.is_file() or digest(archive) != SDK_SHA256:
        with tempfile.TemporaryDirectory(dir=cache) as temp:
            download = Path(temp) / 'sdk.tar.gz'
            subprocess.run(['curl', '--fail', '--location', '--silent', '--show-error',
                            '--proto', '=https', '--proto-redir', '=https',
                            '--max-time', '300', '--output', str(download), SDK_URL], check=True)
            if digest(download) != SDK_SHA256:
                raise RuntimeError('WASI SDK archive checksum mismatch')
            download.replace(archive)
    with tempfile.TemporaryDirectory(dir=cache) as temp:
        with tarfile.open(archive, 'r:gz') as source:
            source.extractall(temp, filter='data')
        (Path(temp) / SDK_NAME).rename(installed)
    return installed


def stage(destination=None):
    destination = Path(destination) if destination else FRONTEND / 'public' / 'wasm' / 'assets'
    destination.mkdir(parents=True, exist_ok=True)
    compiler = sdk() / 'bin' / 'clang'
    version = subprocess.run([str(compiler), '--version'], check=True, capture_output=True, text=True).stdout
    if 'clang version 23.1.0-wasi-sdk' not in version:
        raise RuntimeError(f'Expected WASI SDK 34.0 (clang 23.1.0-wasi-sdk), got: {version}')
    with tempfile.TemporaryDirectory(dir=destination) as temp:
        artifact = Path(temp) / 'native-brainfuck.wasm'
        subprocess.run([
            str(compiler), '--target=wasm32', '-std=c11', '-O3', '-nostdlib',
            '-fno-builtin', '-Wall', '-Wextra', '-Werror',
            '-Wl,--no-entry', '-Wl,--export=__heap_base', '-Wl,--export-memory',
            '-Wl,--max-memory=268435456', '-Wl,--stack-first',
            '-Wl,--strip-all', str(FRONTEND / 'wasm' / 'native' / 'brainfuck.c'),
            '-o', str(artifact),
        ], check=True)
        size = artifact.stat().st_size
        checksum = digest(artifact)
        artifact.replace(destination / artifact.name)
    print(f'Staged native-brainfuck.wasm ({size} bytes, sha256:{checksum})')
    return {'brainfuck': {'worker': 'native-brainfuck', 'options': False}}


if __name__ == '__main__':
    stage()
