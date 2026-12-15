"""Stage local-only Kamilalisp. The sibling jvm profile must also be staged."""
import argparse
import importlib.util
import os
import re
import shutil
import subprocess
import tarfile
import tempfile
import zipfile
from pathlib import Path


FRONTEND = Path(__file__).resolve().parents[1]
PORT = FRONTEND / 'wasm' / 'jvmmore'
VERSION = '0.3.0.1'
RELEASE = f'https://github.com/kspalaiologos/kamilalisp/releases/download/v{VERSION}/kamilalisp-{VERSION}.jar'
RELEASE_HASH = '496d14e3cdde1e9b64630fb2255ff670899f2b7b848e497c99ae78c9e6a017ab'
SOURCE = f'https://codeload.github.com/kspalaiologos/kamilalisp/tar.gz/refs/tags/v{VERSION}'
SOURCE_HASH = '1cfcce062e0c9fd4b0a923b071fae2915a21d5bd2bddef4990dbd8e4e03cbc57'
APFLOAT_CLASS = 'org/apfloat/ApfloatContext.class'


def jvm_stage_module():
    spec = importlib.util.spec_from_file_location('ato_jvm_stage', FRONTEND / 'scripts' / 'stage-jvm.py')
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def class_utf8(value):
    return b'\x01' + len(value).to_bytes(2, 'big') + value


def patch_jar(upstream, work):
    with zipfile.ZipFile(upstream) as source, zipfile.ZipFile(work / 'kamilalisp.jar', 'w') as result:
        apfloat = source.read(APFLOAT_CLASS)
        # The locked classfile has one reference to this constant: the existing catch type
        # around ManagementFactory.getMemoryMXBean() in <clinit>. Widen it to also cover
        # UnsatisfiedLinkError from the missing libmanagement (keep the fallback body).
        before = class_utf8(b'java/lang/NoClassDefFoundError')
        after = class_utf8(b'java/lang/LinkageError')
        if apfloat.count(before) != 1:
            raise RuntimeError('Expected exactly one Apfloat management fallback catch type')
        overlay = {
            APFLOAT_CLASS: apfloat.replace(before, after),
            'WI.class': (work / 'classes' / 'WI.class').read_bytes(),
        }
        for member in source.infolist():
            result.writestr(member, overlay.pop(member.filename) if member.filename in overlay else source.read(member))
        if overlay:
            raise RuntimeError(f'Missing expected Kamilalisp classfiles: {list(overlay)}')


def stage(destination):
    destination = Path(destination).resolve()
    jvm = jvm_stage_module()
    cache = Path(os.environ.get('ATO_JVMMORE_CACHE', FRONTEND / '.next' / 'cache' / 'ato-jvmmore'))
    cache.mkdir(parents=True, exist_ok=True)
    javac = os.environ.get('ATO_JVM_JAVAC', 'javac')
    version = subprocess.run([javac, '-version'], capture_output=True, check=True, text=True).stdout
    if not re.search(r'\bjavac 21\b', version):
        raise RuntimeError(f'Kamilalisp JavaBox bootstrap requires JDK 21 javac, got {version.strip()}')
    release = jvm.checked_file(cache, f'kamilalisp-{VERSION}.jar', RELEASE, RELEASE_HASH)
    source = jvm.checked_file(cache, f'kamilalisp-{VERSION}-source.tgz', SOURCE, SOURCE_HASH)
    destination.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=destination) as temp:
        work = Path(temp)
        classes = work / 'classes'
        classes.mkdir()
        subprocess.run([javac, '--release', '19', '-encoding', 'UTF-8', '-g:none', '-cp', str(release),
                        '-d', str(classes), str(PORT / 'WI.java')], check=True)
        subprocess.run([javac, '--release', '21', '-encoding', 'UTF-8', '-g:none',
                        '-d', str(work), str(PORT / 'CompileServer.java')], check=True)
        patch_jar(release, work)
        shutil.rmtree(classes)
        notices = work / 'notices'
        notices.mkdir()
        root = f'kamilalisp-{VERSION}/'
        with tarfile.open(source, 'r:gz') as archive:
            for member in archive:
                if member.name == root + 'LICENSE' or (member.isfile() and member.name.startswith(root + '3rdparty/')):
                    (notices / Path(member.name).name).write_bytes(archive.extractfile(member).read())
        shutil.copyfile(PORT / 'README.md', notices / 'README.md')
        for entry in sorted(work.iterdir()):
            if entry.is_dir():
                target = destination / entry.name
                target.mkdir(exist_ok=True)
                for notice in sorted(entry.iterdir()):
                    notice.replace(target / notice.name)
            else:
                print(f'Staged {entry.name} ({entry.stat().st_size} bytes, sha256:{jvm.digest(entry)})')
                entry.replace(destination / entry.name)
    return {'kamilalisp': {'worker': 'jvmmore', 'options': False, 'requiresIsolation': True}}


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('destination', help='Local experiment asset directory')
    stage(parser.parse_args().destination)
