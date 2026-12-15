"""Stage pinned WebPerl (Perl 5.28.1) and the original /// interpreter."""
import argparse
import hashlib
import os
import re
import shutil
import subprocess
import tarfile
import tempfile
from pathlib import Path
from zipfile import ZipFile


FRONTEND = Path(__file__).resolve().parents[1]
VERSION = 'v0.09-beta'
WEBPERL = f'webperl_prebuilt_{VERSION}'
SLASHES = 'slashes-c3c84c8d98f5dbefe7d1b690c728dac3e5db1131'
SOURCES = {
    f'{WEBPERL}.zip': (
        f'https://github.com/haukex/webperl/releases/download/{VERSION}/{WEBPERL}.zip',
        '5f441249217e90ab378c666f473d4206ab4f44907f6bb0aa8d70834bc38c40dc',
    ),
    f'{SLASHES}.tar.gz': (
        f'https://codeload.github.com/attempt-this-online/slashes/tar.gz/{SLASHES.removeprefix("slashes-")}',
        'a6161e8d3c1cfcd543086e7a22456bdce2d74bb06e5312dde9c897dedd1314f3',
    ),
}
RELEASE_ASSETS = ('emperl.js', 'emperl.wasm', 'emperl.data')
RELEASE_LICENSES = ('LICENSE_artistic.txt', 'LICENSE_gpl.txt')
NOTICES = ('NOTICE.txt', 'emscripten-license.txt', 'cpanel-json-xs-copying.txt',
           'devel-stacktrace-artistic2.txt', 'future-license.txt', 'slashes-cc0.txt')


def digest(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def locked(name, cache):
    url, checksum = SOURCES[name]
    path = cache / name
    if path.is_file() and digest(path) == checksum:
        return path
    with tempfile.TemporaryDirectory(dir=cache) as temp:
        incoming = Path(temp) / name
        subprocess.run(['curl', '--fail', '--location', '--silent', '--show-error',
                        '--proto', '=https', '--proto-redir', '=https', '--max-time', '90',
                        '--output', str(incoming), url], check=True)
        if digest(incoming) != checksum:
            raise RuntimeError(f'{name} artifact checksum mismatch')
        incoming.replace(path)
    return path


def replace_once(code, old, new):
    if code.count(old) != 1:
        raise RuntimeError(f'Unexpected WebPerl glue: {old[:80]}')
    return code.replace(old, new)


def adapt_glue(code):
    # The stock package's WebPerl.pm can evaluate arbitrary JS in the host.
    # Keep the import ABI but make every call return an exception to Perl.
    bridge = re.search(r'function _js_eval_js\(.*?(?=__ATINIT__\.push)', code, re.S)
    socket = re.search(r'function ___syscall102\(.*?(?=function ___syscall118\()', code, re.S)
    if not bridge or not socket:
        raise RuntimeError('Could not locate WebPerl JS bridge or socket syscall')
    code = replace_once(code, bridge[0],
                        'function _js_eval_js(codestr,ilen,wantrv,olen){'
                        'var out="JavaScript bridge disabled in ATOE";'
                        'HEAP32[olen>>2]=out.length;var address=_malloc(out.length+1);'
                        'stringToUTF8(out,address,out.length+1);return address}')
    # Socketcall is the entry into Emscripten's WebSocket transport; ENOSYS.
    code = replace_once(code, socket[0], 'function ___syscall102(){return -38}')
    # The WebPerl main leaves the interpreter alive on success for interactive
    # use. Run its normal destruction path so END blocks and closing streams work.
    code = replace_once(code, 'var ret=Module["_main"](argc,argv,0);exit(ret,true)',
                        'var ret=Module["_main"](argc,argv,0);'
                        'if(ret===0)ret=Module["_emperl_end_perl"]();exit(ret,true)')
    code = replace_once(code, 'wasmMemory=new WebAssembly.Memory({"initial":TOTAL_MEMORY/WASM_PAGE_SIZE})',
                        'wasmMemory=new WebAssembly.Memory({"initial":TOTAL_MEMORY/WASM_PAGE_SIZE,"maximum":4096})')
    return replace_once(code, 'ENV["PWD"]="/";', 'ENV["PWD"]=Module["workingDirectory"];')


def stage(destination=None):
    destination = Path(destination or FRONTEND / 'public' / 'wasm' / 'assets' / 'perl').resolve()
    cache = Path(os.environ.get('ATO_PERL_SOURCE_CACHE', FRONTEND / '.next' / 'cache' / 'ato-perl'))
    cache.mkdir(parents=True, exist_ok=True)
    destination.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=destination) as temp:
        work = Path(temp)
        with ZipFile(locked(f'{WEBPERL}.zip', cache)) as release:
            for name in (*RELEASE_ASSETS, *RELEASE_LICENSES):
                with release.open(f'{WEBPERL}/{name}') as source:
                    if name == 'emperl.js':
                        (work / name).write_text(adapt_glue(source.read().decode('utf-8')), encoding='utf-8')
                    else:
                        with (work / name).open('wb') as target:
                            shutil.copyfileobj(source, target)
        with tarfile.open(locked(f'{SLASHES}.tar.gz', cache), 'r:gz') as archive:
            with archive.extractfile(f'{SLASHES}/slashes') as source:
                (work / 'slashes').write_bytes(source.read())
        for name in NOTICES:
            shutil.copyfile(FRONTEND / 'wasm' / 'perl' / name, work / name)
        for name in (*RELEASE_ASSETS, 'slashes', *RELEASE_LICENSES, *NOTICES):
            path = work / name
            print(f'Staged {name} ({path.stat().st_size} bytes, sha256:{digest(path)})')
            path.replace(destination / name)
    return {key: {'worker': 'perl', 'options': True} for key in ('perl', 'slashes')}


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('destination', nargs='?', help='Override the asset directory')
    stage(parser.parse_args().destination)
