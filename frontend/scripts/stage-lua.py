"""Build the browser Lua CLI with emcc 3.1.69 (e.g. Debian trixie).

Run: python3 frontend/scripts/stage-lua.py
Set ATO_LUA_SOURCE_CACHE to reuse downloaded archives for an offline build.
"""
import argparse
import hashlib
import os
import re
import shutil
import subprocess
import tarfile
import tempfile
from pathlib import Path


FRONTEND = Path(__file__).resolve().parents[1]
LUA = 'lua-5.5.1'
LFS = 'luafilesystem-1_9_0'
SOURCES = {
    LUA: ('https://www.lua.org/ftp/lua-5.5.1.tar.gz',
          '1c4b4068d67061f2a2231ad2b5422e77acea1487ea9890f6320af614f4373dce'),
    LFS: ('https://codeload.github.com/lunarmodules/luafilesystem/tar.gz/refs/tags/v1_9_0',
          '1142c1876e999b3e28d1c236bf21ffd9b023018e336ac25120fb5373aade1450'),
}


def digest(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def unpack(name, cache, work):
    url, sha256 = SOURCES[name]
    archive = cache / f'{name}.tar.gz'
    if not archive.is_file() or digest(archive) != sha256:
        with tempfile.TemporaryDirectory(dir=cache) as temp:
            incoming = Path(temp) / archive.name
            subprocess.run(['curl', '--fail', '--location', '--silent', '--show-error',
                            '--proto', '=https', '--proto-redir', '=https', '--max-time', '60',
                            '--output', str(incoming), url], check=True)
            if digest(incoming) != sha256:
                raise RuntimeError(f'{name} archive checksum mismatch')
            incoming.replace(archive)
    with tarfile.open(archive, 'r:gz') as source:
        source.extractall(work, filter='data')
    return work / name


def stage(destination=None):
    destination = Path(destination or FRONTEND / 'public' / 'wasm' / 'assets' / 'native-lua').resolve()
    compiler = os.environ.get('EMCC', 'emcc')
    version = subprocess.run([compiler, '--version'], check=True, capture_output=True, text=True).stdout
    if not re.search(r'\b3\.1\.69\b', version.splitlines()[0]):
        raise RuntimeError(f'Expected Emscripten 3.1.69, got: {version}')
    cache = Path(os.environ.get('ATO_LUA_SOURCE_CACHE', FRONTEND / '.next' / 'cache' / 'ato-lua'))
    cache.mkdir(parents=True, exist_ok=True)
    destination.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=destination) as temp:
        work = Path(temp)
        lua = unpack(LUA, cache, work)
        lfs = unpack(LFS, cache, work)
        with (FRONTEND / 'wasm' / 'lua' / 'preload-lfs.patch').open('rb') as patch:
            subprocess.run(['patch', '-p1'], stdin=patch, cwd=lua, check=True)
        src = lua / 'src'
        subprocess.run([
            compiler, '-O2', '-DLUA_USE_POSIX', '-I', str(src),
            *(str(path) for path in sorted(src.glob('*.c')) if path.name != 'luac.c'),
            str(lfs / 'src' / 'lfs.c'),
            '-sENVIRONMENT=worker', '-sMODULARIZE=1', '-sEXPORT_NAME=createAtoLua',
            '-sDYNAMIC_EXECUTION=0', '-sEXIT_RUNTIME=1', '-sALLOW_MEMORY_GROWTH=1',
            '-sMAXIMUM_MEMORY=268435456', '-sSTACK_SIZE=1048576', '-sSTACK_OVERFLOW_CHECK=2',
            '-sEXPORTED_RUNTIME_METHODS=FS,callMain',
            '-sINCOMING_MODULE_JS_API=locateFile,noInitialRun,noFSInit,onExit,thisProgram',
            '-o', str(work / 'lua.js'),
        ], check=True)
        shutil.copyfile(lua / 'doc' / 'readme.html', work / 'lua-license.html')
        shutil.copyfile(lfs / 'LICENSE', work / 'luafilesystem-license.txt')
        for name in ['lua.js', 'lua.wasm', 'lua-license.html', 'luafilesystem-license.txt']:
            asset = work / name
            print(f'Staged {name} ({asset.stat().st_size} bytes, sha256:{digest(asset)})')
            asset.replace(destination / name)
    return {'lua': {'worker': 'native-lua', 'options': True}}


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('destination', nargs='?', help='Override the asset directory')
    stage(parser.parse_args().destination)
