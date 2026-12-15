"""Build Neko 2.4.0 with emcc 3.1.69, CMake, Ninja, libgc-dev and zlib1g-dev."""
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
PORT = FRONTEND / 'wasm' / 'neko'
NEKO = 'neko-2-4-0'
GC = 'gc-8.2.8'
SOURCES = {
    NEKO: ('https://codeload.github.com/HaxeFoundation/neko/tar.gz/refs/tags/v2-4-0',
           '232d030ce27ce648f3b3dd11e39dca0a609347336b439a4a59e9a5c0a465ce15'),
    GC: ('https://www.hboehm.info/gc/gc_source/gc-8.2.8.tar.gz',
         '7649020621cb26325e1fb5c8742590d92fb48ce5c259b502faf7d9fb5dabb160'),
}
VM = 'alloc builtins callback interp jit_x86 load module objtable others hash threads stats'.split()
STD = 'buffer date file init int32 math string random serialize sys xml module md5 unicode utf8 memory misc'.split()
EXCLUDED_PRIMITIVES = {'sys_command__1', 'sys_getch__1', 'win_env_changed__0'}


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


def primitive_table(work, compiler, flags, sources):
    # Use actual preprocessor exports: e.g. neko_sprintf__2 expands to sprintf__2.
    exports = set()
    for path in sources:
        c = subprocess.check_output([compiler, *flags, '-E', str(path)], text=True)
        exports.update(re.findall(r'void \*([A-Za-z_]\w*__(?:[0-9]+|MULT))\(\) \{ return \(void\*\)\(&', c))
    entries = []
    for symbol in sorted(exports - EXCLUDED_PRIMITIVES):
        name, arity = symbol.rsplit('__', 1)
        entries.append((name, -1 if arity == 'MULT' else int(arity), symbol))
    if not {'file_open__2', 'module_read__2', 'sprintf__2', 'sys_exit__1'} <= {s for _, _, s in entries}:
        raise RuntimeError('Missing expected Neko compiler primitives')
    table = work / 'primitives.c'
    table.write_text('#include <string.h>\n' +
                     ''.join(f'void *{symbol}(void);\n' for _, _, symbol in entries) + 'typedef struct { const char *name; int argc; void *(*get)(void); } Primitive;\nstatic const Primitive primitives[] = {\n'+
                     ''.join(f'    {{"std@{name}", {arity}, {symbol}}},\n' for name, arity, symbol in entries) + '};\nvoid *ato_neko_primitive(const char *name, int argc) {\n    for (unsigned i = 0; i < sizeof(primitives)/sizeof(primitives[0]); ++i) {\n        if (argc == primitives[i].argc && !strcmp(name, primitives[i].name))\n            return primitives[i].get();\n    }\n    return NULL;\n}\n')
    return table


def stage(destination=None):
    destination = Path(destination or FRONTEND / 'public' / 'wasm' / 'assets' / 'neko').resolve()
    compiler = os.environ.get('EMCC', 'emcc')
    version = subprocess.run([compiler, '--version'], check=True, capture_output=True, text=True).stdout
    if not re.search(r'\b3\.1\.69\b', version.splitlines()[0]):
        raise RuntimeError(f'Expected Emscripten 3.1.69, got: {version}')
    cache = Path(os.environ.get('ATO_NEKO_SOURCE_CACHE', FRONTEND / '.next' / 'cache' / 'ato-neko'))
    cache.mkdir(parents=True, exist_ok=True)
    destination.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=destination) as temp:
        work = Path(temp)
        neko, gc = (unpack(name, cache, work) for name in (NEKO, GC))
        native = work / 'native'
        subprocess.run(['cmake', '-S', str(neko), '-B', str(native), '-G', 'Ninja',
                        '-DNEKO_JIT_DISABLE=ON', *(f'-DWITH_{lib}=OFF' for lib in
                        ('REGEXP', 'UI', 'SSL', 'MYSQL', 'SQLITE', 'APACHE', 'NEKOML'))], check=True)
        # Upstream CMake uses its checked-in nekoc.n bootstrap and compiles nekoboot
        # to generate the original bytecode-embedding nekoc launcher. No user source runs here.
        subprocess.run(['cmake', '--build', str(native), '--target', 'nekoc', '-j4'], check=True)
        collector = work / 'gc-wasm'
        subprocess.run(['emcmake', 'cmake', '-S', str(gc), '-B', str(collector), '-G', 'Ninja',
                        '-DCMAKE_BUILD_TYPE=Release', '-DBUILD_SHARED_LIBS=OFF', '-Denable_threads=OFF',
                        '-Denable_emscripten_asyncify=ON', '-Denable_docs=OFF'], check=True)
        subprocess.run(['cmake', '--build', str(collector), '--target', 'gc', '-j4'], check=True)
        with (PORT / 'browser.patch').open('rb') as patch:
            subprocess.run(['patch', '-p1'], stdin=patch, cwd=neko, check=True)

        include = work / 'include'
        include.mkdir()
        (include / 'gc').symlink_to(gc / 'include')
        header = (native / 'neko.h').read_text()
        header = re.sub(r'^#define NEKO_BUILD_YEAR\s+\d+$', '#define NEKO_BUILD_YEAR 2026', header, flags=re.M)
        header = re.sub(r'^#define NEKO_MODULE_PATH\s+.+$', '#define NEKO_MODULE_PATH "/usr/lib/neko"', header, flags=re.M)
        (include / 'neko.h').write_text(header)
        shutil.copyfile(native / 'osdef.h', include / 'osdef.h')
        flags = ['-O2', '-DNEKO_NO_THREADS', '-D_GNU_SOURCE', f'-I{include}', f'-I{neko / "vm"}',
                 f'-I{neko / "libs/common"}', '-sSUPPORT_LONGJMP=emscripten',
                 '-Wno-deprecated-non-prototype', '-Wno-deprecated-declarations']
        std = [neko / 'libs' / 'std' / f'{name}.c' for name in STD]
        table = primitive_table(work, compiler, flags, std)
        subprocess.run([compiler, *flags, '-Dmain=ato_nekoc_main',
                        '-Dneko_execute_self=ato_nekoc_execute_self', '-c', str(native / 'nekoc.c'),
                        '-o', str(work / 'nekoc.o')], check=True)
        subprocess.run([compiler, *flags, '-Dmain=ato_neko_main', '-c', str(neko / 'vm' / 'main.c'),
                        '-o', str(work / 'main.o')], check=True)
        subprocess.run([
            compiler, *flags, *(str(neko / 'vm' / f'{name}.c') for name in VM), *map(str, std),
            str(neko / 'libs' / 'common' / 'sha1.c'), str(table), str(PORT / 'cli.c'),
            str(work / 'nekoc.o'), str(work / 'main.o'), str(collector / 'libgc.a'),
            '-sASYNCIFY', '-sASYNCIFY_STACK_SIZE=262144', '-sSTACK_SIZE=1048576',
            '-sALLOW_MEMORY_GROWTH=1', '-sMAXIMUM_MEMORY=268435456',
            '-sENVIRONMENT=worker', '-sMODULARIZE=1', '-sEXPORT_NAME=createAtoNeko',
            '-sDYNAMIC_EXECUTION=0', '-sASSERTIONS=1', '-sFORCE_FILESYSTEM=1',
            '-sEXPORTED_FUNCTIONS=_ato_neko_run', '-sEXPORTED_RUNTIME_METHODS=FS,ccall',
            '-sINCOMING_MODULE_JS_API=noFSInit,wasmBinary', '-o', str(work / 'neko.js'),
        ], check=True)
        shutil.copyfile(neko / 'LICENSE', work / 'neko-license.txt')
        shutil.copyfile(gc / 'README.QUICK', work / 'bdwgc-license.txt')
        for name in ('neko.js', 'neko.wasm', 'neko-license.txt', 'bdwgc-license.txt'):
            asset = work / name
            print(f'Staged {name} ({asset.stat().st_size} bytes, sha256:{digest(asset)})')
            asset.replace(destination / name)
    return {'neko': {'worker': 'neko', 'options': True}}


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('destination', nargs='?', help='Override the asset directory')
    stage(parser.parse_args().destination)
