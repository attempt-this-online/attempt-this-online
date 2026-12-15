"""Remove host-language evaluation and auto-start from SWI's pinned browser glue."""
import argparse
import re
from pathlib import Path


def inert_callbacks(match):
    # These are generated offsets into the Wasm file; a relink can change them.
    offsets = re.findall(r'(?:^|,)(\d+):', match[1])
    if len(offsets) != 4:
        raise RuntimeError('Unexpected SWI-Prolog JS host callbacks')
    return 'var ASM_CONSTS={' + ','.join(f'{offset}:()=>0' for offset in offsets) + '};'


def adapt_glue(source):
    # The upstream browser embedding pre-js contains an automatic initialiser,
    # a fetch bridge and arbitrary host JS property traversal/eval. ATO only
    # needs raw Prolog CLI exports; do not ship those host bridges.
    edits = (
        (r'(?s)let prolog;Module\.noInitialRun=true;.*?(?=var programArgs=\[\];)', ''),
        (r'var ASM_CONSTS=\{(.*?)\};', inert_callbacks),
        (r'var _emscripten_run_script=ptr=>\{eval\(UTF8ToString\(ptr\)\)\};',
         'var _emscripten_run_script=()=>{};'),
        (r'var getHeapMax=\(\)=>2147483648;', 'var getHeapMax=()=>268435456;'),
    )
    for pattern, replacement in edits:
        source, count = re.subn(pattern, replacement, source)
        if count != 1:
            raise RuntimeError(f'Unexpected upstream SWI-Prolog JS glue: {pattern}')
    return source


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('source', type=Path)
    parser.add_argument('destination', type=Path)
    args = parser.parse_args()
    args.destination.write_bytes(adapt_glue(args.source.read_text(encoding='utf-8')).encode('utf-8'))
