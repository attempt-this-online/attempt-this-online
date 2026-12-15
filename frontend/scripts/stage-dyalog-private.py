"""Stage the restricted Dyalog preview for a marked private ATO build only."""
import argparse
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import stat
import subprocess
import tarfile
import tempfile

ROOT = Path(__file__).resolve().parents[2]
PROFILE = ROOT / 'frontend/wasm/dyalog-private'
PREFIX = './opt/mdyalog/21.0/64/unicode/'
MARKER = b'ATO private build; do not deploy\n'
CHUNK = 256 * 1024


def require_private():
    marker = ROOT / '.ato-private-build'
    explicit = os.getenv('ATO_PRIVATE_BUILD_ROOT')
    if (os.getenv('ATO_WASM_EXPERIMENTAL') != '1' or os.getenv('ATO_DYALOG_LOCAL_USE') != '1'
            or 'dyalog-private' not in {x.strip() for x in os.getenv('ATO_WASM_PORTS', '').split(',')}
            or not explicit or Path(explicit).resolve() != ROOT or marker.is_symlink() or not marker.is_file()
            or marker.stat().st_size != len(MARKER) or marker.read_bytes() != MARKER):
        raise ValueError('Dyalog requires explicit local use in a marked private build (see dyalog-private/README.md)')


def plain(path):
    fd = os.open(path, os.O_RDONLY | os.O_NONBLOCK | os.O_NOFOLLOW)
    stream = os.fdopen(fd, 'rb')
    if not stat.S_ISREG(os.fstat(stream.fileno()).st_mode):
        stream.close()
        raise ValueError(f'Not a regular Dyalog input: {path.name}')
    return stream


def checked_stream(source, target, pin):
    remaining = pin['size']
    target.parent.mkdir(parents=True, exist_ok=True)
    digest = hashlib.sha256()
    with target.open('xb') as dest:
        while remaining:
            data = source.read(min(CHUNK, remaining))
            if not data:
                raise ValueError(f'Truncated Dyalog asset: {target.name}')
            digest.update(data)
            dest.write(data)
            remaining -= len(data)
        if source.read(1) or digest.hexdigest() != pin['sha256']:
            raise ValueError(f'Dyalog asset size/SHA-256 mismatch: {target.name}')


def verified_copy(source, target, pin):
    with plain(source) as stream:
        if os.fstat(stream.fileno()).st_size != pin['size']:
            raise ValueError(f'Dyalog input length mismatch: {source.name}')
        checked_stream(stream, target, pin)


def path_ok(name):
    path = PurePosixPath(name)
    return bool(path.parts) and not path.is_absolute() and all(p not in ('', '.', '..') for p in name.split('/'))


def checked_tar(tar, prefix, members, aliases, output):
    if not all(path_ok(name) for name in members) or not aliases.keys() <= members.keys() or not all(
            name in members and name not in aliases for name in aliases.values()):
        raise ValueError('Invalid locked Dyalog archive layout')
    seen = set()
    for entry in tar:
        if not entry.name.startswith(prefix):
            continue
        name = entry.name.removeprefix(prefix)
        if name not in members:
            continue
        if name in seen:
            raise ValueError(f'Duplicate Dyalog archive member: {name}')
        seen.add(name)
        if name in aliases:
            if not entry.islnk() or entry.linkname != prefix + aliases[name]:
                raise ValueError(f'Wrong Dyalog archive alias: {name}')
            continue
        pin = members[name]
        if not entry.isfile() or not 1 <= entry.size == pin['size'] <= 16 * 1024**2:
            raise ValueError(f'Invalid regular Dyalog archive member: {name}')
        with tar.extractfile(entry) as source:
            checked_stream(source, output / name, pin)
    if seen != members.keys():
        raise ValueError('Dyalog archive is missing locked members')
    for name, target in aliases.items():
        verified_copy(output / target, output / name, members[name])


def unpack_deb(verified, lock, output):
    vendor = lock['vendor']
    fields = dict(line.split(': ', 1) for line in subprocess.check_output(
        ['dpkg-deb', '-f', str(verified), 'Package', 'Architecture', 'Version'], text=True, timeout=15).splitlines())
    expected = {key.capitalize(): vendor[key] for key in ('package', 'architecture', 'version')}
    if fields != expected:
        raise ValueError('Wrong Dyalog package identity')
    with subprocess.Popen(['dpkg-deb', '--fsys-tarfile', str(verified)], stdout=subprocess.PIPE) as proc:
        try:
            with tarfile.open(fileobj=proc.stdout, mode='r|') as archive:
                checked_tar(archive, PREFIX, lock['runtime'], lock['runtime_aliases'], output)
            while proc.stdout.read(CHUNK):  # drain tar padding
                pass
        except BaseException:
            proc.kill()
            raise
        if proc.wait():
            raise ValueError('Could not read the verified Dyalog package data')


def stage(destination):
    require_private()
    setting = os.getenv('ATO_DYALOG_INPUTS')
    if not setting:
        raise ValueError('Set ATO_DYALOG_INPUTS to an external verified cache directory')
    cache = Path(setting).resolve(strict=True)
    if not cache.is_dir() or cache.is_relative_to(ROOT):
        raise ValueError('Dyalog inputs must be outside the source checkout')
    destination = Path(destination).absolute()
    if destination.is_symlink() or not destination.is_dir() or any(destination.iterdir()):
        raise ValueError('Expected an empty private Dyalog stage directory')
    lock_path = PROFILE / 'assets.lock.json'
    lock = json.loads(lock_path.read_text())
    if lock['release_ready'] is not False:
        raise ValueError('The Dyalog profile must stay private')
    with plain(ROOT / 'yargs.c') as source:
        if hashlib.sha256(source.read(65537)).hexdigest() != lock['yargs']['source_sha256']:
            raise ValueError('The checkout yargs.c does not match the reviewed helper build')
    with tempfile.TemporaryDirectory(prefix='.dyalog-private-', dir=destination.parent) as temp:
        private = Path(temp)
        tree = private / 'assets'
        tree.mkdir()
        for name in ('vendor', 'sdk'):
            item = lock[name]
            verified_copy(cache / item['file'], private / name, item)
        with tarfile.open(private / 'sdk', 'r:gz') as archive:
            checked_tar(archive, 'package/', lock['sdk']['members'], {}, tree / 'sdk')
        unpack_deb(private / 'vendor', lock, tree / 'runtime')
        verified_copy(ROOT / 'runners/dyalog_apl', tree / 'runner', lock['runner'])
        for key, name in (('distro', 'debian.erofs'), ('yargs', 'yargs')):
            pin = lock[key]
            verified_copy(cache / pin['file'], tree / name, pin)
        (tree / 'assets.lock.json').write_bytes(lock_path.read_bytes())
        for name in ('run.mjs', 'request.mjs'):
            (tree / name).write_bytes((PROFILE / name).read_bytes())
        tree.rename(destination)  # replace the scheduler's empty leaf after all checks
    return {'dyalog_apl': {'worker': 'dyalog-private', 'options': False, 'requiresIsolation': True}}


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('directory', help='existing empty private stage directory')
    args = parser.parse_args()
    try:
        print(json.dumps(stage(args.directory)))
    except (OSError, ValueError, tarfile.TarError, subprocess.SubprocessError) as exc:
        parser.exit(1, f'stage-dyalog-private: {exc}\n')
