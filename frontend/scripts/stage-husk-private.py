"""Build the pinned private Husk generator; reuse the separately staged browser GHC."""

import os
from pathlib import Path
import re
import runpy
import shutil
import subprocess
import tarfile
import tempfile

FRONT = Path(__file__).resolve().parents[1]
SUPPORT = FRONT / 'wasm/held-golf-private'
REVISION = '03b3cf96e93824075cc70cef4bb3fd7242bd2ad0'
SOURCE_SHA = '83351f8c765213683385f7d82765b742a72bdbd15c4f5833a62dae045a8e1884'
GHC_VERSION = '9.10.3.20260731'
SOURCES = frozenset('Builtins Codegen Codepage Debug DecompressString Defs Expr FileQuoter Husk Infer InputParser IntSeq Parser PrattParser'.split())
DICTIONARY_BYTES = 12_009_774
WASM_LIMIT = 32 * 2**20
GHC_MARKER = '    const truncated = [false,false], counts = [0,0], buffers ='


def unpack(archive, target):
    prefix = f'Husk-{REVISION}/'
    expected = {name + '.hs': 65_536 for name in SOURCES}
    expected['revdictionary.tsv'] = DICTIONARY_BYTES
    found = set()
    with tarfile.open(archive, 'r:gz') as source:
        for item in source:
            if not item.name.startswith(prefix):
                continue
            name = item.name[len(prefix):]
            if name not in expected:
                continue
            if (name in found or not item.isfile() or not 0 < item.size <= expected[name]
                    or (name == 'revdictionary.tsv' and item.size != DICTIONARY_BYTES)):
                raise ValueError(f'Unexpected Husk source member: {name}')
            with source.extractfile(item) as src, (target / name).open('xb') as dest:
                shutil.copyfileobj(src, dest)
            found.add(name)
    if found != expected.keys():
        raise ValueError(f'Missing pinned Husk source members: {sorted(expected.keys() - found)}')


def replace_once(text, old, new):
    if text.count(old) != 1:
        raise ValueError(f'Expected a unique Husk port anchor: {old.strip()}')
    return text.replace(old, new, 1)


def adapt_generator(source):
    # Same handoff used by the standalone private harness; no program rewriting.
    main = source / 'Husk.hs'
    text = replace_once(main.read_text(encoding='utf-8'), 'import System.Process\n', '')
    text = replace_once(text, '(getArgs)\n', '(getArgs, getEnv)\n')
    start = text.index('                                                        (_, Just hout')
    end = text.index('    (_, _, errs)', start)
    handoff = ('handoff <- getEnv "ATO_HUSK_HANDOFF"',
               'withFile handoff WriteMode $ \\handle -> do',
               '  hSetEncoding handle utf8',
               '  hPutStr handle $ intercalate "\\0" (outfile : map fst typedArgs)')
    main.write_text(text[:start] + ''.join(' ' * 56 + line + '\n' for line in handoff) + text[end:], encoding='utf-8')
    builtins = source / 'Builtins.hs'
    builtins.write_text(re.sub(r'\bforall\b', 'huskForall', builtins.read_text(encoding='utf-8')), encoding='utf-8')
    decoder = source / 'DecompressString.hs'
    text = decoder.read_text(encoding='utf-8')
    split = '    getDict = do'
    if text.count(split) != 1:
        raise ValueError('Husk dictionary patch no longer matches')
    decoder.write_text(text.split(split, 1)[0] + '    getDict = readFile "/revdictionary.tsv"\n', encoding='utf-8')


def runtime_host(source, preload):
    before = GHC_MARKER
    after = preload + '    const {truncated, counts} = data.huskOutputState, buffers ='
    source = replace_once(source, "const base = './assets/ghchost/';",
                          "const base = new URL('./assets/ghchost/', self.location.href).href;")
    return replace_once(source, before, after)


def stage(destination):
    kit = runpy.run_path(str(SUPPORT / 'private_stage.py'))
    dest = kit['require_private'](FRONT, destination, 'husk-private', 'ATO_PRIVATE_HUSK')
    archive = kit['private_input'](FRONT, 'ATO_HUSK_ARCHIVE')
    kit['verify'](archive, SOURCE_SHA, 32 * 2**20)
    if not (dest.parent / 'ghchost/index.json').is_file():
        raise ValueError('Select and stage the shared ghchost profile first')
    tool = kit['private_input'](FRONT, 'ATO_HUSK_TOOLCHAIN', directory=True)
    marker = tool / 'relocated'
    if not marker.is_file() or marker.read_text(encoding='utf-8') != str(tool):
        raise ValueError('Expected an external relocated stage-haskell toolchain directory')
    cc = tool / 'ghc/bin/wasm32-wasi-ghc'
    env = os.environ | {'PATH': str(tool / 'sdk/bin') + os.pathsep + os.environ['PATH']}
    if subprocess.check_output([cc, '--numeric-version'], text=True, env=env, timeout=15).strip() != GHC_VERSION:
        raise ValueError(f'Expected verified wasm32-wasi-ghc {GHC_VERSION}')
    host = runtime_host((FRONT / 'public/wasm/ghchost.js').read_text(encoding='utf-8'),
                        (SUPPORT / 'husk-preload.js').read_text(encoding='utf-8'))
    with kit['pending_leaf'](dest) as leaf, tempfile.TemporaryDirectory(dir=dest.parent) as temp:
        src = Path(temp)
        unpack(archive, src)
        adapt_generator(src)
        wasm = leaf / 'husk.wasm'
        subprocess.run([cc, '--make', 'Husk.hs', '-O0', '-w', '-rtsopts=none', '-optl-Wl,--max-memory=268435456',
                        '-o', wasm], cwd=src, env=env, check=True, timeout=600)
        with wasm.open('rb') as f:
            if not 8 <= wasm.stat().st_size <= WASM_LIMIT or f.read(4) != b'\0asm':
                raise ValueError('Unexpected compiler output for the private Husk generator')
        for name in ['Defs.hs', 'IntSeq.hs']:
            text = (src / name).read_text(encoding='utf-8').replace('ps@ ~(p:t)', 'ps@(~(p:t))')
            (leaf / name).write_text('{-# OPTIONS_GHC -w #-}\n' + text, encoding='utf-8')
        shutil.copyfile(src / 'revdictionary.tsv', leaf / 'revdictionary.tsv')
        (leaf / 'host.js').write_text(host, encoding='utf-8')
        kit['receipt'](leaf, revision=REVISION, source_sha256=SOURCE_SHA, generator_compiler=GHC_VERSION)
    return {'husk': {'worker': 'husk-private', 'options': True}}
