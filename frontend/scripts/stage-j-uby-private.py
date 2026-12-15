"""Stage only a private J-uby preload overlay for the ordinary pinned Ruby worker."""

import hashlib
from pathlib import Path
import runpy
import struct

FRONT = Path(__file__).resolve().parents[1]
SUPPORT = FRONT / 'wasm/held-golf-private'
SOURCE_SHA = 'f37c4674ebe99857811e9f9bfb4ba46e209c0ad7fb8c4086218949170cf23a5b'
RUBY_SHA = '348305ee0b4e4cdb84ec169223e33721899548577a42a421725b71e481afff11'
REVISION = 'd95e2d0786ee639a7cf63f48a1404d657c56fbcd'
OVERLAY_LIMIT = 8192
RUBY_BYTES = 34_719_962


def overlay(func):
    if len(func) != 6304 or hashlib.sha256(func).hexdigest() != SOURCE_SHA:
        raise ValueError('Unexpected pinned J-uby func.rb size or SHA-256')
    records = [(b'/opt/J-uby/fixnum.rb', b'Fixnum = Integer unless defined?(Fixnum)\n'),
               (b'/opt/J-uby/func.rb', func)]
    data = b''.join(struct.pack('<II', len(path), len(source)) + path + source for path, source in records)
    if len(data) > OVERLAY_LIMIT:
        raise ValueError('Private preload overlay exceeds worker limit')
    return data


def stage(destination):
    kit = runpy.run_path(str(SUPPORT / 'private_stage.py'))
    dest = kit['require_private'](FRONT, destination, 'j-uby-private', 'ATO_PRIVATE_J_UBY')
    func = kit['private_input'](FRONT, 'ATO_J_UBY_FUNC')
    with func.open('rb') as src:
        data = overlay(src.read(6305))
    ruby = dest.parent / 'ruby'
    if not (ruby / 'ruby-files.bin.gz').is_file():
        raise ValueError('Select and stage the shared ruby profile first')
    kit['verify'](ruby / 'ruby.wasm', RUBY_SHA, 35 * 2**20, size=RUBY_BYTES)
    with kit['pending_leaf'](dest) as leaf:
        (leaf / 'preloads.bin').write_bytes(data)
        kit['receipt'](leaf, revision=REVISION, source_sha256=SOURCE_SHA, ruby_wasm_sha256=RUBY_SHA)
    return {'j_uby': {'worker': 'j-uby-private', 'options': True}}
