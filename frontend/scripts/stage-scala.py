"""Stage original Scala 2 script compiler for the local-only sibling JavaBox profile."""
import argparse
import importlib.util
import os
import shutil
import subprocess
import tarfile
import tempfile
from pathlib import Path


FRONTEND = Path(__file__).resolve().parents[1]
VERSION = '2.13.8'
ARCHIVE = f'scala-{VERSION}.tgz'
URL = f'https://github.com/scala/scala/releases/download/v{VERSION}/{ARCHIVE}'
SHA256 = '2cb31d8469c651839f0e9c837a1ab06550d031726752f54906be1b9de01314cf'


def stage(destination):
    destination = Path(destination).resolve()
    destination.mkdir(parents=True, exist_ok=True)
    spec = importlib.util.spec_from_file_location('ato_jvm_stage', FRONTEND / 'scripts/stage-jvm.py')
    jvm = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(jvm)
    cache = Path(os.environ.get('ATO_SCALA_CACHE', FRONTEND / '.next/cache/ato-scala'))
    cache.mkdir(parents=True, exist_ok=True)
    archive = jvm.checked_file(cache, ARCHIVE, URL, SHA256)
    with tempfile.TemporaryDirectory(dir=destination) as tmp:
        work = Path(tmp)
        with tarfile.open(archive, 'r:gz') as tar:
            # The root NOTICE explicitly references this third-party license inventory.
            (work / 'doc').mkdir()
            (work / 'doc/LICENSE.md').write_bytes(tar.extractfile(f'scala-{VERSION}/doc/LICENSE.md').read())
            for member in tar:
                path = Path(member.name)
                if member.isfile() and path.parent.as_posix() == f'scala-{VERSION}/doc/licenses':
                    licenses = work / 'doc/licenses'
                    licenses.mkdir(exist_ok=True)
                    (licenses / path.name).write_bytes(tar.extractfile(member).read())
                if member.isfile() and (member.name in (f'scala-{VERSION}/LICENSE', f'scala-{VERSION}/NOTICE')
                        or path.parent.as_posix() == f'scala-{VERSION}/lib' and path.suffix == '.jar'):
                    with (work / path.name).open('wb') as out:
                        shutil.copyfileobj(tar.extractfile(member), out)
        subprocess.run([os.environ.get('ATO_JVM_JAVAC', 'javac'), '--release', '21', '-g:none',
                        '-d', str(work), str(FRONTEND / 'wasm/scala/CompileServer.java')], check=True)
        for path in work.iterdir():
            if path.is_dir():
                shutil.copytree(path, destination / path.name, dirs_exist_ok=True)
            else:
                path.replace(destination / path.name)
    return {'scala2': {'worker': 'scala', 'options': False, 'requiresIsolation': True}}


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('destination')
    stage(parser.parse_args().destination)
