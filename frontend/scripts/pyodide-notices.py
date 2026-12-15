#!/usr/bin/env python3
"""Assemble known notices for Pyodide 0.27.7 and the pinned wheels; never copy runtime binaries."""

import argparse
import hashlib
import io
import json
from pathlib import Path
import re
import shutil
import tempfile
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, build_opener
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parents[2]
MANIFEST = ROOT / 'frontend/wasm/pyodide-notices/inputs.json'
DISK_FLOOR = 20 * 2**30
MAX_NOTICES = 2 * 2**20
EXTERNAL_NOTICE_URLS = {
    'https://netlib.org/f2c/libf2c.zip',
    'https://www.unicode.org/license.txt',
    'https://www.unicode.org/Public/16.0.0/ucd/ReadMe.txt',
}


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        raise ValueError(f'Unexpected redirect fetching pinned notice: {req.full_url}')


def same_bytes(data, spec, label):
    if len(data) != spec['bytes'] or hashlib.sha256(data).hexdigest() != spec['sha256']:
        raise ValueError(f'Size or SHA-256 mismatch: {label}')


def pinned_read(path, spec):
    with path.open('rb') as f:
        data = f.read(spec['bytes'] + 1)
    same_bytes(data, spec, path)
    return data


def fetch(spec, cache, offline):
    path = cache / spec['sha256']
    try:
        return pinned_read(path, spec)
    except (FileNotFoundError, ValueError):
        if offline:
            raise
    with build_opener(NoRedirect).open(spec['url'], timeout=20) as r:
        data = r.read(spec['bytes'] + 1)
    same_bytes(data, spec, spec['url'])
    with tempfile.TemporaryDirectory(dir=cache) as tmp:
        temp = Path(tmp) / 'notice'
        temp.write_bytes(data)
        temp.replace(path)
    return data


def validate_manifest(manifest):
    sizes = 0
    for name, spec in manifest['raw_notices'].items():
        if not re.fullmatch(r'[A-Za-z0-9._-]+\.txt', name):
            raise ValueError(f'Invalid notice name: {name}')
        u = urlsplit(spec['url'])
        raw_github = (u.scheme, u.netloc) == ('https', 'raw.githubusercontent.com') and not (u.query or u.fragment)
        if not raw_github and spec['url'] not in EXTERNAL_NOTICE_URLS:
            raise ValueError(f'Expected a pinned official HTTPS notice URL: {spec["url"]}')
        if not re.fullmatch(r'[a-f0-9]{64}', spec['sha256']) or not 0 < spec['bytes'] <= MAX_NOTICES:
            raise ValueError(f'Invalid notice size/digest: {name}')
        sizes += spec['bytes']
    if not 0 < sizes <= MAX_NOTICES:
        raise ValueError('Notice inputs exceed the bundle limit')
    return sizes


def exact_notice(data, spec, name):
    if 'extract' not in spec:
        return data
    if spec['extract'] == 'zip-member':
        with ZipFile(io.BytesIO(data)) as archive:
            member = archive.getinfo(spec['member'])
            if member.is_dir() or not 0 < member.file_size <= MAX_NOTICES:
                raise ValueError(f'Invalid notice archive member: {name}')
            comment = archive.read(member)
    else:
        count = {'first-c-comment': 1, 'first-two-c-comments': 2}.get(spec['extract'])
        match = re.match(rb'/\*.*?\*/' if count == 1 else rb'/\*.*?\*/\s*/\*.*?\*/', data, re.S) if count else None
        if match is None:
            raise ValueError(f'Expected a leading license comment: {name}')
        comment = match[0] + b'\n'
    if hashlib.sha256(comment).hexdigest() != spec['notice_sha256']:
        raise ValueError(f'Extracted notice SHA-256 mismatch: {name}')
    return comment


def verify_assets(assets, specs):
    if assets is None:
        return None
    for name, spec in specs.items():
        path = assets / name
        with path.open('rb') as f:
            if path.stat().st_size != spec['bytes'] or hashlib.file_digest(f, 'sha256').hexdigest() != spec['sha256']:
                raise ValueError(f'Candidate asset does not match the reviewed bytes: {name}')
            if 'members' in spec:
                with ZipFile(f) as wheel:
                    compiled = {n for n in wheel.namelist() if n.endswith(('.so', '.a'))}
                    if compiled != spec['members'].keys():
                        raise ValueError(f'Compiled member inventory mismatch: {name}')
                    for n, member in spec['members'].items():
                        with wheel.open(n) as payload:
                            same_bytes(payload.read(member['bytes'] + 1), member, f'{name}:{n}')
    return specs


def write_json(path, data):
    path.write_text(json.dumps(data, sort_keys=True, indent=2) + '\n', encoding='utf-8')


def stage(destination, cache, *, offline=False, assets=None, profiles=None):
    manifest_bytes = MANIFEST.read_bytes()
    manifest = json.loads(manifest_bytes)
    size = validate_manifest(manifest)
    choices = manifest['profiles']
    selected = choices.keys() if profiles is None else set(profiles)
    if not selected or selected - choices.keys():
        raise ValueError(f'Unknown or empty profile selection: {sorted(selected - choices.keys())}')
    chosen = {key: choices[key] for key in selected}
    notice_names = {n for profile in chosen.values() for n in profile['notices']}
    source_names = {n for profile in chosen.values() for n in profile['source']}
    asset_names = {n for profile in chosen.values() for n in profile['assets']}
    if destination.exists() or destination.is_symlink():
        raise ValueError('Destination must be new')
    if shutil.disk_usage('/').free < DISK_FLOOR + size * 2 + 1024**2:
        raise ValueError('Insufficient free space on root filesystem; retain 20 GiB')
    verified = verify_assets(assets, {n: manifest['expected_assets'][n] for n in sorted(asset_names)})
    cache = cache / ('pyodide-notices-' + manifest['runtime'])
    if not offline:
        cache.mkdir(mode=0o700, parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=destination.parent) as tmp:
        tree = Path(tmp) / 'bundle'
        tree.mkdir(mode=0o700)
        (tree / 'notices').mkdir()
        checksums = {}
        for name in sorted(notice_names):
            spec = manifest['raw_notices'][name]
            relative = 'notices/' + name
            data = exact_notice(fetch(spec, cache, offline), spec, name)
            (tree / relative).write_bytes(data)
            checksums[relative] = {'sha256': hashlib.sha256(data).hexdigest(), 'bytes': len(data)}
        write_json(tree / 'index.json', {
            'schema': 1,
            'runtime': manifest['runtime'],
            'revision': manifest['revision'],
            'profiles': {key: {'source': [manifest['sources'][s]['url'] for s in spec['source']],
                               'notices': ['notices/' + n for n in spec['notices']]}
                         for key, spec in chosen.items()},
            'source_pins': {n: manifest['sources'][n] for n in source_names},
            'unresolved': manifest['unresolved'],
        })
        index = (tree / 'index.json').read_bytes()
        checksums['index.json'] = {'sha256': hashlib.sha256(index).hexdigest(), 'bytes': len(index)}
        write_json(tree / 'receipt.json', {
            'input_manifest_sha256': hashlib.sha256(manifest_bytes).hexdigest(),
            'candidate_assets_verified': verified,
            'files': checksums,
            'bytes_excluding_receipt': sum(f['bytes'] for f in checksums.values()),
        })
        if destination.exists() or destination.is_symlink():
            raise ValueError('Destination appeared while staging')
        tree.rename(destination)
    return len(checksums) - 1


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('destination', type=Path, help='new notice output directory outside this checkout')
    parser.add_argument('--cache', type=Path, required=True, help='private cache directory outside this checkout')
    parser.add_argument('--offline', action='store_true', help='verify and reuse cache; never fetch')
    parser.add_argument('--assets', type=Path, help='verify exact candidate bytes for selected profiles, without copying them')
    parser.add_argument('--profile', action='append', help='limit to one or more notice profiles (default: all)')
    args = parser.parse_args()
    if args.destination.is_symlink():
        parser.error('Destination must not be a symlink')
    destination = args.destination.resolve()
    cache = args.cache.resolve()
    if (destination.is_relative_to(ROOT) or cache.is_relative_to(ROOT)
            or cache.is_relative_to(destination) or destination.is_relative_to(cache)):
        parser.error('Use separate output and cache locations outside the checkout')
    try:
        count = stage(destination, cache, offline=args.offline, assets=args.assets, profiles=args.profile)
    except (OSError, ValueError) as e:
        parser.exit(1, f'Pyodide notice staging failed: {e}\n')
    print(f'Staged {count} known Pyodide notices ({destination / "receipt.json"}); not release clearance')


if __name__ == '__main__':
    main()
