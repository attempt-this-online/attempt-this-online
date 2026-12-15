"""Stage a private Husk worker using a pinned archive and existing GHC toolchains."""
import argparse
import hashlib
import os
from pathlib import Path
import re
import shutil
import subprocess
import tarfile
import tempfile

HERE = Path(__file__).resolve().parent
FRONT = HERE.parents[1]
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('site', type=Path)
parser.add_argument('--husk', required=True, type=Path)
parser.add_argument('--toolchain', required=True, type=Path)
parser.add_argument('--ghchost-assets', required=True, type=Path)
args = parser.parse_args()
site = args.site.resolve()
if os.environ.get('ATO_PRIVATE_GOLF') != '1' or site.is_relative_to(FRONT.parent) or FRONT.parent.is_relative_to(site):
    parser.error('Set ATO_PRIVATE_GOLF=1 and choose a new private site outside the repository')
if hashlib.sha256(args.husk.read_bytes()).hexdigest() != '83351f8c765213683385f7d82765b742a72bdbd15c4f5833a62dae045a8e1884':
    parser.error('Unexpected Husk archive')
tool = args.toolchain.resolve()
cc = tool / 'ghc/bin/wasm32-wasi-ghc'
if subprocess.check_output([cc, '--numeric-version'], text=True).strip() != '9.10.3.20260731':
    parser.error('Expected previously relocated stage-haskell toolchain')
assets = args.ghchost_assets.resolve(strict=True)
if not (assets / 'index.json').is_file():
    parser.error('Expected previously staged ghchost assets')
site.mkdir(mode=0o700)
ws = site / 'wasm'
ws.mkdir()
(ws / 'assets').mkdir()
(ws / 'assets/ghchost').symlink_to(assets, target_is_directory=True)
(site / 'index.html').write_text('<!doctype html><title>Private Husk profile</title>')
with tempfile.TemporaryDirectory() as work:
    with tarfile.open(args.husk) as tar:
        tar.extractall(work, filter='data')
    src = next(Path(work).iterdir())
    main = src / 'Husk.hs'
    # Keep the CLI and generator. Replace runhaskell argv with a UTF-8 transfer
    # record identifying the generated file and the original normalized inputs.
    text = main.read_text().replace('import System.Process\n', '').replace('(getArgs)\n', '(getArgs, getEnv)\n', 1)
    start = text.index('                                                        (_, Just hout')
    end = text.index('    (_, _, errs)', start)
    indent = ' ' * 56
    handoff = ('handoff <- getEnv "ATO_HUSK_HANDOFF"',
               'withFile handoff WriteMode $ \\handle -> do',
               '  hSetEncoding handle utf8',
               '  hPutStr handle $ intercalate "\\0" (outfile : map fst typedArgs)')
    main.write_text(text[:start] + ''.join(indent + line + '\n' for line in handoff) + text[end:])
    builtins = src / 'Builtins.hs'
    builtins.write_text(re.sub(r'\bforall\b', 'huskForall', builtins.read_text()))
    decoder = src / 'DecompressString.hs'
    decoder.write_text(decoder.read_text().split('    getDict = do')[0] + '    getDict = readFile "/revdictionary.tsv"\n')
    subprocess.run([cc, '--make', 'Husk.hs', '-O0', '-w', '-rtsopts=none', '-optl-Wl,--max-memory=268435456', '-o', ws / 'husk.wasm'], cwd=src,
                   env=os.environ | {'PATH': str(tool / 'sdk/bin') + os.pathsep + os.environ['PATH']}, check=True)
    for name in ['Defs.hs', 'IntSeq.hs']:
        text = (src / name).read_text().replace('ps@ ~(p:t)', 'ps@(~(p:t))')
        (ws / name).write_text('{-# OPTIONS_GHC -w #-}\n' + text)
    shutil.copyfile(src / 'revdictionary.tsv', ws / 'revdictionary.tsv')
shutil.copyfile(HERE / 'husk.js', ws / 'husk.js')
shutil.copyfile(FRONT / 'public/wasm/wasi-host.js', ws / 'wasi-host.js')
host = (FRONT / 'public/wasm/ghchost.js').read_text()
marker = '    const truncated = [false,false], counts = [0,0], buffers ='
if host.count(marker) != 1:
    raise RuntimeError('ghchost loader changed; review private hooks')
(ws / 'host.js').write_text(host.replace(marker, (HERE / 'preload.js').read_text() +
                                        '    const {truncated, counts} = data.huskOutputState, buffers ='))
shutil.copyfile(HERE / 'README.md', site / 'PRIVATE-NO-REDISTRIBUTION.md')
