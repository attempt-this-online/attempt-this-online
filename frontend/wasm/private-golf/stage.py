"""Private probes only. Never fetch interpreters or write into the checkout."""
import argparse
import gzip
import hashlib
import json
import os
import shutil
import struct
import subprocess
import tempfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
FRONT = HERE.parents[1]
NOTICE = 'Private original-interpreter test only. No verified redistribution grant. Do not publish this tree.'
RUBY_WASM_SHA = '348305ee0b4e4cdb84ec169223e33721899548577a42a421725b71e481afff11'
RUBY_EXTENSION_SHA = 'f37c4674ebe99857811e9f9bfb4ba46e209c0ad7fb8c4086218949170cf23a5b'
K_SOURCE_SHA = '25ddbd6bb11ff9fb0d4440cf7aefd21b33bb89bbe8f5044d4adfb387cabd4daa'
MIN_FREE = int(15.6 * 2**30)
parser = argparse.ArgumentParser(description=NOTICE)
parser.add_argument('destination', type=Path, help='new directory outside checkout')
parser.add_argument('--func-rb', type=Path)
parser.add_argument('--ruby-assets', type=Path, default=FRONT / 'public/wasm/assets/ruby')
parser.add_argument('--k-c', type=Path)
args = parser.parse_args()
site = args.destination.resolve()
if (os.getenv('ATO_PRIVATE_GOLF') != '1' or site.is_relative_to(FRONT.parent)
        or site.exists() or not (args.func_rb or args.k_c)):
    parser.error('require ATO_PRIVATE_GOLF=1, local source(s), and a new site outside checkout')


def sha256(path):
    with path.open('rb') as f:
        return hashlib.file_digest(f, 'sha256').hexdigest()


def checked(path, expected, size):
    if path.stat().st_size != size:
        parser.error(f'{path}: wrong pinned source size')
    data = path.read_bytes()
    if hashlib.sha256(data).hexdigest() != expected:
        parser.error(f'{path}: wrong pinned source digest')
    return data


ruby = args.func_rb and checked(args.func_rb, RUBY_EXTENSION_SHA, 6304)
k = args.k_c and checked(args.k_c, K_SOURCE_SHA, 112476)
free_at_admission = shutil.disk_usage('/').free
if free_at_admission < MIN_FREE + 64 * 2**20:
    parser.error('low disk: refusing private build')
print(NOTICE, flush=True)
with tempfile.TemporaryDirectory(dir=site.parent) as tmp:
    root = Path(tmp) / 'site'
    root.mkdir(mode=0o700)
    (root / 'index.html').write_text('<!doctype html><title>Private probe</title>' + NOTICE)
    profiles = {}
    if ruby:
        assets = root / 'assets' / 'ruby'
        assets.mkdir(parents=True)
        src = args.ruby_assets
        if sha256(src / 'ruby.wasm') != RUBY_WASM_SHA:
            parser.error('expected the CRuby 3.4.1 WASI CLI from ruby.wasm 2.10.1')
        for name in ('ruby.wasm', 'wasi.js', 'wasi_defs.js', 'fd.js', 'fs_mem.js', 'debug.js',
                     'ruby-license.txt', 'ruby-wasm-license.txt', 'ruby-wasm-notice.txt',
                     'wasi-license-MIT.txt', 'wasi-license-APACHE.txt', 'brain-flak-license.txt', 'labyrinth-license.txt'):
            shutil.copyfile(src / name, assets / name)
        bundle = 'ruby-files.bin.gz'
        with gzip.open(src / bundle, 'rb') as original, gzip.GzipFile(assets / bundle, 'wb', compresslevel=1, mtime=0) as out:
            shutil.copyfileobj(original, out)
            for path, data in [(b'/opt/J-uby/fixnum.rb', b'Fixnum = Integer unless defined?(Fixnum)\n'),
                               (b'/opt/J-uby/func.rb', ruby)]:
                out.write(struct.pack('<II', len(path), len(data)) + path + data)
        shutil.copyfile(FRONT / 'public/wasm/ruby.js', root / 'ruby.js')
        shutil.copyfile(HERE / 'j_uby.js', root / 'j_uby.js')
        profiles['j_uby'] = {'revision': 'd95e2d0786ee639a7cf63f48a1404d657c56fbcd',
                             'source_sha256': RUBY_EXTENSION_SHA, 'ruby_pack_base_sha256': sha256(src / bundle),
                             'ruby_wasm_version': '2.10.1', 'cruby_version': '3.4.1'}
    if k:
        cc = os.environ.get('EMCC', 'emcc')
        emscripten = subprocess.check_output([cc, '--version'], text=True).splitlines()[0]
        if ' 3.1.69 ' not in emscripten:
            parser.error('expected Emscripten 3.1.69')
        source = Path(tmp) / 'k.c'
        source.write_bytes(k)
        if shutil.disk_usage('/').free < MIN_FREE + 16 * 2**20:
            parser.error('low disk before compilation')
        subprocess.run([cc, str(source), '-O2', '-fno-strict-aliasing', '-fwrapv', '-sMODULARIZE=1',
                        '-sEXPORT_NAME=createKtye', '-sENVIRONMENT=worker', '-sDYNAMIC_EXECUTION=0',
                        '-sEXIT_RUNTIME=1', '-sALLOW_MEMORY_GROWTH=1', '-sMAXIMUM_MEMORY=268435456',
                        '-sSTACK_SIZE=8388608', '-sEXPORTED_RUNTIME_METHODS=FS,callMain',
                        '-sINCOMING_MODULE_JS_API=locateFile,noInitialRun,noFSInit,onExit,thisProgram',
                        '-o', str(root / 'k.js')], check=True)
        shutil.copyfile('/usr/share/doc/emscripten/copyright', root / 'emscripten-notice.txt')
        shutil.copyfile(FRONT / 'public/wasm/webvm-cli.js', root / 'webvm-cli.js')
        shutil.copyfile(HERE / 'k_ktye.js', root / 'k_ktye.js')
        profiles['k_ktye'] = {'revision': 'd1eaeffc287d3db3fa36a1f0641bc6989007d242',
                              'release_asset': 383569638, 'source_sha256': K_SOURCE_SHA,
                              'compiler': emscripten, 'status': 'diagnostic only; original script fixture fails'}
    free_before_install = shutil.disk_usage('/').free
    if free_before_install < MIN_FREE:
        parser.error('low disk: refusing to retain private build')
    manifest = {str(p.relative_to(root)): {'sha256': sha256(p), 'bytes': p.stat().st_size}
                for p in sorted(root.rglob('*')) if p.is_file()}
    (root / 'private-receipt.json').write_text(json.dumps({
        'notice': NOTICE, 'profiles': profiles, 'files': manifest,
        'root_free_at_admission': free_at_admission, 'root_free_before_install': free_before_install,
        'asset_logical_bytes': sum(p['bytes'] for p in manifest.values()),
    }, indent=2) + '\n')
    root.rename(site)
