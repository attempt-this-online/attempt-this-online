"""Build the pinned browser Knight and oK CLIs on QuickJS with emcc 3.1.69.

Run: python3 frontend/scripts/stage-script.py [asset-directory]
Set ATO_SCRIPT_SOURCE_CACHE to reuse downloaded archives for an offline build.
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
SUPPORT = FRONTEND / 'wasm' / 'script'
KNIGHT = '199c203aa8e4b7917db5a8ca560ad11bda4586f5'
OK = '97956bf6f2ea795178cd19bd7ae80ebe3a4111de'
QUICKJS = '2025-09-13'
SOURCES = {
    f'javascript-{KNIGHT}': (
        f'https://codeload.github.com/knight-lang/javascript/tar.gz/{KNIGHT}',
        '1d0501eab35253931f20c0ecb6731ff97aabef7ba2c487a12fba5a09645465fc',
    ),
    f'ok-{OK}': (
        f'https://codeload.github.com/JohnEarnest/ok/tar.gz/{OK}',
        'd337ce5f7a9d0560cbf38ae6f6e9ff1fb2173af8896caebb604bf1a604535457',
    ),
    f'quickjs-{QUICKJS}': (
        f'https://bellard.org/quickjs/quickjs-{QUICKJS}-2.tar.xz',
        '996c6b5018fc955ad4d06426d0e9cb713685a00c825aa5c0418bd53f7df8b0b4',
    ),
}


def digest(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def unpack(name, cache, work):
    url, sha256 = SOURCES[name]
    archive = cache / f'{name}.archive'
    if not archive.is_file() or digest(archive) != sha256:
        with tempfile.TemporaryDirectory(dir=cache) as temp:
            incoming = Path(temp) / archive.name
            subprocess.run(['curl', '--fail', '--location', '--silent', '--show-error',
                            '--proto', '=https', '--proto-redir', '=https', '--max-time', '60',
                            '--output', str(incoming), url], check=True)
            if digest(incoming) != sha256:
                raise RuntimeError(f'{name} archive checksum mismatch')
            incoming.replace(archive)
    with tarfile.open(archive, 'r:*') as source:
        source.extractall(work, filter='data')
    return work / name


def emit_source(header, variable, source):
    assert b'\0' not in source
    header.write(f'static const char {variable}[] =\n')
    for i in range(0, len(source), 80):
        chunk = ''.join(f'\\x{byte:02x}' for byte in source[i:i+80])
        header.write(f'    "{chunk}"\n')
    header.write('    ;\n')


def generate_header(path, knight, ok):
    # The pinned revision ships its CLI at ./knight, not bin/knight.js as in the ATO runner.
    # Package.json marks it as ESM. Use that original launcher, with its shebang stripped.
    knight_cli = (knight / 'knight').read_bytes().split(b'\n', 1)[1]
    # CommonJS wrappers for the original oK CLI and its two local requires.
    ok_cli = bytearray(b'(() => {\nconst modules = {\n')
    for module, filename in [('./oK', 'oK.js'), ('./convert', 'convert.js')]:
        ok_cli += f'"{module}": function(module, exports, require) {{\n'.encode()
        ok_cli += (ok / filename).read_bytes() + b'\n},\n'
    ok_cli += b''' };
const cache = Object.create(null);
function require(name) {
  if (!Object.hasOwn(modules, name)) return __atoRequire(name);
  if (!Object.hasOwn(cache, name)) {
    const module = cache[name] = { exports: {} };
    modules[name].call(module.exports, module, module.exports, require);
  }
  return cache[name].exports;
}
(function(require) {
'''
    ok_cli += (ok / 'repl.js').read_bytes().split(b'\n', 1)[1]
    ok_cli += b'\n})(require);\n})();\n'
    modules = {
        f'/opt/knight/src/{file.name}': file.read_bytes()
        for file in sorted((knight / 'src').glob('*.js'))
    }
    modules.update({
        'fs': b'export const { readFileSync, readSync } = __atoRequire("fs");',
        'child_process': b'export function execSync() { throw new Error("Knight shell commands are unavailable in the browser"); }',
    })
    with path.open('w') as header:
        emit_source(header, 'shim_source', (SUPPORT / 'shim.js').read_bytes())
        emit_source(header, 'knight_cli', knight_cli)
        emit_source(header, 'ok_cli', ok_cli)
        for i, source in enumerate(modules.values()):
            emit_source(header, f'module_{i}', source)
        header.write('static const struct { const char *name, *source; } modules[] = {\n')
        for i, name in enumerate(modules):
            header.write(f'    {{"{name}", module_{i}}},\n')
        header.write('};\n')


def stage(destination=None):
    destination = Path(destination or FRONTEND / 'public' / 'wasm' / 'assets' / 'script').resolve()
    compiler = os.environ.get('EMCC', 'emcc')
    version = subprocess.run([compiler, '--version'], check=True, capture_output=True, text=True).stdout
    if not re.search(r'\b3\.1\.69\b', version.splitlines()[0]):
        raise RuntimeError(f'Expected Emscripten 3.1.69, got: {version}')
    cache = Path(os.environ.get('ATO_SCRIPT_SOURCE_CACHE', FRONTEND / '.next' / 'cache' / 'ato-script'))
    cache.mkdir(parents=True, exist_ok=True)
    destination.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=destination) as temp:
        work = Path(temp)
        knight = unpack(f'javascript-{KNIGHT}', cache, work)
        ok = unpack(f'ok-{OK}', cache, work)
        quickjs = unpack(f'quickjs-{QUICKJS}', cache, work)
        generate_header(work / 'sources.h', knight, ok)
        subprocess.run([
            compiler, '-O2', '-D_GNU_SOURCE', '-fwrapv', f'-DCONFIG_VERSION="{QUICKJS}"',
            '-I', str(quickjs), '-I', str(work), str(SUPPORT / 'host.c'),
            *(str(quickjs / f'{name}.c') for name in ['quickjs', 'dtoa', 'libregexp', 'libunicode', 'cutils']),
            '-sENVIRONMENT=worker', '-sMODULARIZE=1', '-sEXPORT_NAME=createAtoScript',
            '-sDYNAMIC_EXECUTION=0', '-sEXIT_RUNTIME=1', '-sALLOW_MEMORY_GROWTH=1',
            '-sMAXIMUM_MEMORY=268435456', '-sSTACK_SIZE=2097152', '-sSTACK_OVERFLOW_CHECK=2',
            '-sEXPORTED_RUNTIME_METHODS=FS,callMain',
            '-sINCOMING_MODULE_JS_API=locateFile,noInitialRun,noFSInit,onExit',
            '-o', str(work / 'script.js'),
        ], check=True)
        shutil.copyfile(quickjs / 'LICENSE', work / 'quickjs-license.txt')
        shutil.copyfile(ok / 'LICENSE.txt', work / 'ok-license.txt')
        shutil.copyfile(SUPPORT / 'knight-license.txt', work / 'knight-license.txt')
        for name in ['script.js', 'script.wasm', 'quickjs-license.txt', 'ok-license.txt', 'knight-license.txt']:
            asset = work / name
            print(f'Staged {name} ({asset.stat().st_size} bytes, sha256:{digest(asset)})')
            asset.replace(destination / name)
    return {'knight': {'worker': 'script', 'options': False},
            'k_ok': {'worker': 'script', 'options': True}}


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('destination', nargs='?', help='Override the asset directory')
    stage(parser.parse_args().destination)
