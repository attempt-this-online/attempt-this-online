#!/usr/bin/env python3
"""Offline local-only Kotlin stages. Never pulls an image or runs a container."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import tarfile
import tempfile
import zipfile

HERE = Path(__file__).resolve().parent
LAYER = '3d6516fa28a7e0dc4627789a298423e8b928e343b38c97d7fad4611a46e9264d'
JARS = set("""
annotations-13.0.jar
kotlin-compiler.jar
kotlin-daemon-client.jar
kotlin-daemon.jar
kotlin-main-kts.jar
kotlin-reflect.jar
kotlin-runner.jar
kotlin-script-runtime.jar
kotlin-scripting-common.jar
kotlin-scripting-compiler-impl.jar
kotlin-scripting-compiler.jar
kotlin-scripting-jvm.jar
kotlin-stdlib-jdk7.jar
kotlin-stdlib-jdk8.jar
kotlin-stdlib.jar
kotlinx-coroutines-core-jvm.jar
trove4j.jar
""".split())
FLAGS = ['--add-exports', 'java.base/jdk.internal.org.objectweb.asm=ALL-UNNAMED',
         '--add-exports', 'java.base/jdk.internal.org.objectweb.asm.commons=ALL-UNNAMED']


def stage(layer, dest):
    if dest.exists() and (not dest.is_dir() or any(dest.iterdir())):
        raise SystemExit('Refusing to overwrite an existing nonempty destination')
    dest.parent.mkdir(parents=True, exist_ok=True)
    with layer.open('rb') as src, tempfile.TemporaryDirectory(dir=dest.parent) as tmp:
        if hashlib.file_digest(src, 'sha256').hexdigest() != LAYER:
            raise SystemExit('Wrong Kotlin image layer SHA-256')
        src.seek(0)
        work = Path(tmp)
        out = work / 'stage'
        out.mkdir()
        (out / 'licenses').mkdir()
        with tarfile.open(fileobj=src, mode='r|gz') as archive:
            for member in archive:
                p = Path(member.name)
                if not member.isfile():
                    continue
                if p.parent == Path('usr/share/kotlin/lib') and p.name in JARS:
                    dst = out / p.name
                elif p.parent == Path('usr/share/licenses/kotlin'):
                    dst = out / 'licenses' / p.name
                elif p == Path('usr/share/kotlin/build.txt'):
                    dst = out / 'build.txt'
                else:
                    continue
                with archive.extractfile(member) as inp, dst.open('xb') as target:
                    shutil.copyfileobj(inp, target)
        if JARS != {p.name for p in out.glob('*.jar')} or (out / 'build.txt').read_text().strip() != '1.9.21-release-633':
            raise SystemExit('Incomplete distribution')
        subprocess.run(['javac', *FLAGS, '-d', work, HERE / 'FullFrames.java'], check=True)
        subprocess.run(['javac', '--release', '17', '-d', out, HERE / 'CompileServer.java'], check=True)
        for name in ['trove4j.jar', 'kotlin-compiler.jar']:
            framed = work / name
            subprocess.run(['java', *FLAGS, '-cp', str(work) + os.pathsep + str(out / '*'),
                            'FullFrames', out / name, framed], check=True)
            framed.replace(out / name)
        shutil.copyfile(HERE / 'README.md', out / 'ATO-KOTLIN.txt')
        out.rename(dest)


# Opt-in legacy CLI: this distribution has a built-in .kts evaluator.
LEGACY_SHA256 = 'e48292fdfed42f44230bc01f92ffd17002101d8c5aeedfa3dba3cb29c5b6ea7b'
LEGACY_BUILD = '1.2.71-release-64'
LEGACY_JARS = [
    'kotlin-compiler.jar', 'kotlin-stdlib.jar', 'kotlin-stdlib-jdk7.jar', 'kotlin-stdlib-jdk8.jar',
    'kotlin-reflect.jar', 'kotlin-script-runtime.jar', 'annotations-13.0.jar',
]


def stage_legacy(archive, dest):
    if dest.exists() and (not dest.is_dir() or any(dest.iterdir())):
        raise ValueError('Refusing to overwrite an existing nonempty destination')
    archive = archive.resolve(strict=True)
    if archive.is_relative_to(HERE.parents[2]):
        raise ValueError('Provide the Kotlin compiler ZIP outside the checkout')
    dest.parent.mkdir(parents=True, exist_ok=True)
    with archive.open('rb') as src, tempfile.TemporaryDirectory(dir=dest.parent) as tmp:
        if hashlib.file_digest(src, 'sha256').hexdigest() != LEGACY_SHA256:
            raise ValueError('Wrong legacy Kotlin compiler ZIP SHA-256')
        work = Path(tmp)
        out = work / 'stage'
        out.mkdir()
        libs = work / 'lib'
        libs.mkdir()
        with zipfile.ZipFile(src) as z:
            if z.read('kotlinc/build.txt').decode().strip() != LEGACY_BUILD:
                raise ValueError('Unexpected legacy Kotlin compiler build')
            for name in LEGACY_JARS:
                with z.open('kotlinc/lib/' + name) as inp, (libs / name).open('xb') as target:
                    shutil.copyfileobj(inp, target)
            for name in z.namelist():
                if name.startswith('kotlinc/license/') and not name.endswith('/'):
                    path = out / name.removeprefix('kotlinc/')
                    path.parent.mkdir(parents=True, exist_ok=True)
                    path.write_bytes(z.read(name))
        (out / 'build.txt').write_text(LEGACY_BUILD + '\n')
        (out / 'jars.json').write_text(json.dumps(LEGACY_JARS) + '\n')
        subprocess.run(['javac', *FLAGS, '-d', work, HERE / 'FullFrames.java'], check=True)
        subprocess.run(['javac', '--release', '17', '-d', out, HERE / 'legacy/CompileServer.java'], check=True)
        for name in LEGACY_JARS:
            subprocess.run(['java', '-Xmx512m', *FLAGS, '-cp', str(work) + os.pathsep + str(libs / '*'),
                            'FullFrames', libs / name, out / name, '--store'], check=True)
        shutil.copyfile(HERE / 'README.md', out / 'ATO-KOTLIN.txt')
        out.rename(dest)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('dest', type=Path)
    parser.add_argument('--layer', type=Path, default=os.environ.get('ATO_KOTLIN_LAYER'))
    args = parser.parse_args()
    if not args.layer:
        parser.error('pass --layer PATH or set ATO_KOTLIN_LAYER to the existing pinned layer')
    stage(args.layer, args.dest)
