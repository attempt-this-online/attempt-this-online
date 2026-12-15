"""Stage selected private Unkernel interpreters from exact offline release archives."""
import argparse
from collections import defaultdict
import hashlib
import json
import os
from pathlib import Path
import shutil
import stat
import subprocess
import tarfile
import zipfile

ROOT = Path(__file__).resolve().parents[2]
PORT = ROOT / 'frontend/wasm/unkernel'
LANGUAGES = ('node', 'deno', 'sbcl', 'factor')
SDK_FILES = ('LICENSE', 'LICENSE-MIT', 'THIRD-PARTY.md', 'package.json',
             'dist/web.mjs', 'dist/_chunks/core.mjs', 'dist/unkernel.wasm')
KERNEL = (13346400, '462be42ae29e3b0797dbb49fd55bf1a092d8b7f31c4dcd781c42038edd52d61b')
ELFS = {
    'node': (86166384, 'b2d48bfb33c8fc7306dea08b8e6c035efd1eeaa78e50c6f7c4c2c147717a8703'),
    'deno': (87971176, 'f09244447cc8b457198f4979fd1533b7ad6d65816ac5260aecbe8d1d508e12a5'),
}
CHUNK = 256 * 1024


def selected(value):
    names = value.split(',')
    if not set(names) <= set(LANGUAGES) or len(set(names)) != len(names):
        raise ValueError('Specify unique comma-separated ATO_UNKERNEL_LANGUAGES: node,deno,sbcl,factor')
    return names


def plan(names):
    lock = json.loads((PORT / 'inputs.json').read_text())
    return {name: pin for group in ('common', *names) for name, pin in lock[group].items()}


def digest(path, size):
    if path.stat().st_size != size:
        raise ValueError(f'Incorrect size: {path.name}')
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def verify(path, size, sha256):
    if digest(path, size) != sha256:
        raise ValueError(f'Incorrect SHA-256: {path.name}')


def bounded_copy(source, output, size, label):
    remaining = size
    while remaining:
        data = source.read(min(remaining, CHUNK))
        if not data:
            raise ValueError(f'Truncated asset: {label}')
        output.write(data)
        remaining -= len(data)
    if source.read(1):
        raise ValueError(f'Oversized asset: {label}')


def extract(source, destination, size, sha256=None):
    destination.parent.mkdir(exist_ok=True, parents=True)
    with source, destination.open('xb') as output:
        bounded_copy(source, output, size, destination.name)
    if sha256:
        verify(destination, size, sha256)


def tar_entry(archive, name, target, *, limit, pin=None):
    item = archive.getmember(name)
    if not item.isfile() or not 0 < item.size <= limit or (pin and item.size != pin[0]):
        raise ValueError(f'Unexpected regular archive member: {name}')
    extract(archive.extractfile(item), target, item.size, pin[1] if pin else None)


def deb_members(archive, members):
    seen = set()
    with subprocess.Popen(['dpkg-deb', '--fsys-tarfile', str(archive)], stdout=subprocess.PIPE) as proc:
        try:
            with tarfile.open(fileobj=proc.stdout, mode='r|') as stream:
                for item in stream:
                    if item.name not in members:
                        continue
                    target, size, sha256, mode = members[item.name]
                    if item.name in seen or not item.isfile() or item.size != size or (
                        mode is not None and item.mode & 0o777 != mode
                    ):
                        raise ValueError(f'Unexpected Debian archive member: {item.name}')
                    extract(stream.extractfile(item), target, size, sha256)
                    seen.add(item.name)
                while proc.stdout.read(CHUNK):  # drain padding before waiting
                    pass
        except BaseException:
            proc.kill()
            raise
        if proc.wait() or seen != members.keys():
            raise ValueError(f'Missing expected files in {archive.name}')


def factor(root, inputs):
    rows = json.loads((PORT / 'factor-files.json').read_text())
    targets = {row['path']: row for row in rows}
    target = root / 'factor/factor'
    target.mkdir(parents=True)
    plan_by_package = defaultdict(dict)
    for row in rows:
        if 'package' in row:
            plan_by_package[row['package']][row['member']] = (
                root / 'factor' / row['path'], row['size'], row['sha256'], None)
    for name, members in plan_by_package.items():
        deb_members(inputs[name], members)
    packed_pin = targets['factor/vocabularies.bin']
    vocab = {}
    found = set()
    packed_path = target / 'vocabularies.bin'
    with tarfile.open(inputs['factor-linux-x86-64-0.102.tar.gz'], 'r|gz') as archive, packed_path.open('xb') as packed:
        for item in archive:
            if item.name in ('factor/factor', 'factor/factor.image'):
                pin = targets[item.name]
                if item.name in found or not item.isfile() or item.size != pin['size']:
                    raise ValueError(f'Unexpected Factor member: {item.name}')
                found.add(item.name)
                extract(archive.extractfile(item), root / 'factor' / item.name, item.size, pin['sha256'])
            elif item.isfile() and item.name.startswith(('factor/core/', 'factor/basis/', 'factor/extra/', 'factor/work/')):
                name = item.name.removeprefix('factor/')
                if any(part in ('', '.', '..') for part in name.split('/')) or name in vocab or (
                    item.size < 0 or item.size > packed_pin['size'] - packed.tell()
                ) or len(vocab) >= 32768:
                    raise ValueError('Unexpected Factor vocabulary entry')
                vocab[name] = [packed.tell(), item.size]
                with archive.extractfile(item) as source:
                    bounded_copy(source, packed, item.size, name)
    if len(found) != 2:
        raise ValueError('Incomplete Factor executable/image')
    verify(packed_path, packed_pin['size'], packed_pin['sha256'])
    index = target / 'vocab-index.json'
    index.write_text(json.dumps(vocab, separators=(',', ':')), encoding='utf-8')
    pin = targets['factor/vocab-index.json']
    verify(index, pin['size'], pin['sha256'])
    write_json(root / 'factor-files.json', [
        {key: row[key] for key in ('path', 'size', 'sha256')} for row in rows])


def write_json(path, value):
    path.write_text(json.dumps(value, separators=(',', ':')) + '\n', encoding='utf-8')


def assemble(root, inputs, names):
    with tarfile.open(inputs['unkernel.tgz'], 'r:gz') as archive:
        for name in SDK_FILES:
            tar_entry(archive, 'package/' + name, root / 'sdk' / name, limit=14 * 1024**2)
    verify(root / 'sdk/dist/unkernel.wasm', *KERNEL)
    image = plan(())['debian.erofs']
    extract(inputs['debian.erofs'].open('rb'), root / 'debian.erofs', image['size'], image['sha256'])
    if 'node' in names:
        with tarfile.open(inputs['node-v18.8.0-linux-arm64.tar.xz'], 'r:xz') as archive:
            tar_entry(archive, 'node-v18.8.0-linux-arm64/bin/node', root / 'node-aarch64', limit=ELFS['node'][0], pin=ELFS['node'])
            tar_entry(archive, 'node-v18.8.0-linux-arm64/LICENSE', root / 'notices/node-LICENSE', limit=1024**2)
    if 'deno' in names:
        with zipfile.ZipFile(inputs['deno-aarch64-unknown-linux-gnu.zip']) as archive:
            item = archive.getinfo('deno')
            size, sha = ELFS['deno']
            if item.file_size != size or item.is_dir() or stat.S_ISLNK(item.external_attr >> 16):
                raise ValueError('Unexpected Deno executable member')
            extract(archive.open(item), root / 'deno-aarch64', size, sha)
    if 'sbcl' in names:
        rows = json.loads((PORT / 'sbcl-files.json').read_text())
        members = {'./usr/' + row['path']: (root / 'sbcl' / row['path'], row['size'], row['sha256'], row['mode'])
                   for row in rows}
        members['./usr/share/doc/sbcl/copyright'] = (
            root / 'notices/sbcl-copyright', 11751, '3107a0b340a0d718c5e5525ce4d4060b20b0fe125a2ea10548133eddda6c26f1', None)
        deb_members(inputs['sbcl_2.2.8-2_arm64.deb'], members)
        with tarfile.open(inputs['sbcl_2.2.8.orig.tar.bz2'], 'r:bz2') as archive:
            for name in ('COPYING', 'CREDITS'):
                tar_entry(archive, 'sbcl-2.2.8/' + name, root / 'notices' / ('sbcl-' + name), limit=256 * 1024)
        shutil.copyfile(PORT / 'sbcl-files.json', root / 'sbcl-files.json')
    if 'factor' in names:
        factor(root, inputs)
    for name in ('run.mjs', 'request.mjs'):
        shutil.copyfile(PORT / name, root / name)
    write_json(root / 'enabled.json', names)


def stage(destination):
    if os.getenv('ATO_WASM_EXPERIMENTAL') != '1' or os.getenv('ATO_UNKERNEL_LOCAL_REVIEW') != '1':
        raise ValueError('Unkernel is private: require ATO_WASM_EXPERIMENTAL=1 and ATO_UNKERNEL_LOCAL_REVIEW=1')
    names = selected(os.getenv('ATO_UNKERNEL_LANGUAGES', ''))
    raw_input = os.getenv('ATO_UNKERNEL_INPUTS')
    if not raw_input:
        raise ValueError('Set ATO_UNKERNEL_INPUTS to an external verified cache directory')
    inputs_root = Path(raw_input).resolve(strict=True)
    if not inputs_root.is_dir() or inputs_root.is_relative_to(ROOT):
        raise ValueError('Unkernel inputs must be a directory outside the source checkout')
    destination = Path(destination)
    if destination.is_symlink() or not destination.is_dir() or any(destination.iterdir()):
        raise ValueError('Expected the scheduler’s empty Unkernel profile directory')
    inputs = {}
    for name, pin in plan(names).items():
        path = inputs_root / name
        if not path.is_file() or path.is_symlink():
            raise ValueError(f'Missing regular Unkernel input: {name}')
        verify(path, pin['size'], pin['sha256'])
        inputs[name] = path
    try:
        assemble(destination, inputs, names)
    except BaseException:
        for path in destination.iterdir():
            if path.is_dir() and not path.is_symlink():
                shutil.rmtree(path)
            else:
                path.unlink()
        raise
    return {name: {'worker': 'unkernel', 'options': True, 'requiresIsolation': True} for name in names}


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--inputs-for', required=True, help='comma-separated requested languages; print pinned input TSV only')
    args = parser.parse_args()
    for filename, pin in plan(selected(args.inputs_for)).items():
        print(filename, pin['size'], pin['sha256'], pin['url'], sep='\t')
