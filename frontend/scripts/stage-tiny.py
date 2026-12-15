"""Rebuild the tiny dialect VM with the shared pinned WASI SDK (no runtime downloads)."""
import argparse
import runpy
import shutil
import subprocess
import tempfile
from pathlib import Path

FRONTEND = Path(__file__).resolve().parents[1]
SOURCE = FRONTEND / 'wasm' / 'tiny'


def stage(destination):
    destination = Path(destination)
    destination.mkdir(parents=True, exist_ok=True)
    native = runpy.run_path(str(Path(__file__).with_name('stage-native.py')))
    compiler = native['sdk']() / 'bin' / 'clang'
    version = subprocess.run([str(compiler), '--version'], check=True, capture_output=True, text=True).stdout
    if 'clang version 23.1.0-wasi-sdk' not in version:
        raise RuntimeError(f'Expected WASI SDK 34.0 (clang 23.1.0-wasi-sdk), got: {version}')
    with tempfile.TemporaryDirectory(dir=destination) as temp:
        artifact = Path(temp) / 'tiny-brainfuck.wasm'
        subprocess.run([
            str(compiler), '--target=wasm32', '-std=c11', '-O3', '-nostdlib',
            '-fno-builtin', '-Wall', '-Wextra', '-Werror',
            '-Wl,--no-entry', '-Wl,--export=__heap_base', '-Wl,--export-memory',
            '-Wl,--max-memory=33554432', '-Wl,--stack-first', '-Wl,--strip-all',
            str(SOURCE / 'dialects.c'), '-o', str(artifact),
        ], check=True)
        size = artifact.stat().st_size
        checksum = native['digest'](artifact)
        artifact.replace(destination / artifact.name)
    shutil.copyfile(SOURCE / 'README.md', destination / 'NOTICE.md')
    shutil.copyfile(FRONTEND.parent / 'LICENCE.txt', destination / 'LICENCE.txt')
    print(f'Staged tiny-brainfuck.wasm ({size} bytes, sha256:{checksum})')
    return {
        language: {'worker': 'tiny-brainfuck', 'options': language == 'brainbool'}
        for language in (
            'alphuck', 'brainbool', 'brainlove', 'tinybf', 'extended_brainfuck_type_I',
            'random_brainfuck', 'ooocode',
        )
    }


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('destination', type=Path, help='Asset leaf (assets/tiny)')
    print(stage(parser.parse_args().destination))
