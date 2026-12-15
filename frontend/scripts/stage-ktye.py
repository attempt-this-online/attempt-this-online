"""Stage the pinned modern Ktye batch runtime from explicit offline inputs."""
import hashlib
import json
import os
import shutil
from pathlib import Path

FRONTEND = Path(__file__).resolve().parents[1]
PORT = FRONTEND / 'wasm' / 'private-golf'


def stage(destination):
    if os.getenv('ATO_WASM_EXPERIMENTAL') != '1':
        raise ValueError('Ktye is opt-in; set ATO_WASM_EXPERIMENTAL=1 for local verification')
    raw_input = os.getenv('ATO_KTYE_BUILD')
    if not raw_input:
        raise ValueError('Set ATO_KTYE_BUILD to the verified offline Ktye build directory')
    source = Path(raw_input).resolve()
    if source.is_relative_to(FRONTEND.parent):
        raise ValueError('Keep the offline Ktye build outside the source checkout')
    lock_path = PORT / 'ktye-lock.json'
    lock = json.loads(lock_path.read_text())
    payload = {}
    for name, spec in lock['files'].items():
        with (source / name).open('rb') as asset:
            data = asset.read(spec['bytes'] + 1)
        if (len(data) != spec['bytes'] or hashlib.sha256(data).hexdigest() != spec['sha256']):
            raise ValueError(f'Ktye asset checksum/size mismatch: {name}')
        payload[name] = data
    with (source / 'emscripten-notice.txt').open('rb') as notice_file:
        notice = notice_file.read(1024 * 1024 + 1)
    if not 0 < len(notice) <= 1024 * 1024:
        raise ValueError('Expected the Emscripten notice, at most 1 MiB')
    payload['emscripten-notice.txt'] = notice
    destination = Path(destination)
    if any(destination.iterdir()):
        raise ValueError('Expected the scheduler’s empty Ktye profile directory')
    for name, data in payload.items():
        (destination / name).write_bytes(data)
    shutil.copyfile(lock_path, destination / lock_path.name)
    shutil.copyfile(PORT / 'k_ktye_batch.js', destination / 'k_ktye_batch.js')
    return {'k_ktye': {'worker': 'ktye', 'options': True}}
