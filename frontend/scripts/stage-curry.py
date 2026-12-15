"""Stage original PAKCS 3.6.0 with a WASI frontend and SWI-Prolog Wasm backend."""
import argparse
import base64
import fcntl
import importlib.util
import json
import os
import shutil
import subprocess as sp
import tempfile
from pathlib import Path


FRONTEND = Path(__file__).resolve().parents[1]
PORT = FRONTEND / 'wasm/curry'
VERSION = '3.6.0'
RELEASE = f'https://www.curry-lang.org/pakcs/download/pakcs-{VERSION}'
ARCHIVES = {
    f'pakcs-{VERSION}-src.tar.gz': (RELEASE + '-src.tar.gz',
        'd6bea3118dde10611229c01ea62ce255bc6922f40bb424ba974b6b054dd2186a'),
    f'pakcs-{VERSION}-amd64-Linux.tar.gz': (RELEASE + '-amd64-Linux.tar.gz',
        '9a08c8e9740a6dd5651a41bb24d1577adb9f18043e306d27efcdc28e4b620f71'),
}
DEPS = {'clock': '0.8.4', 'extra': '1.8.1', 'file-embed': '0.0.16.0', 'network-uri': '2.6.4.2',
        'set-extra': '1.4.2', 'syb': '0.7.4', 'th-compat': '0.1.7'}


def load(path):
    spec = importlib.util.spec_from_file_location(path.stem, path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def run(*command, **kwargs):
    return sp.run(command, check=True, **kwargs)


def unpack(archive, path):
    path.mkdir()
    run('tar', '-xf', archive, '-C', path, '--strip-components=1', '--no-same-owner')


def compile_frontend(hs, frontend, output):
    cache = Path(os.environ.get('ATO_HASKELL_CACHE', FRONTEND / '.next/cache/ato-haskell')).resolve()
    cache.mkdir(parents=True, exist_ok=True)
    with (cache / 'stage.lock').open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        ghc, compiler, cabal, env = hs.toolchain(cache)
        hs.cabal_ready(cabal, ghc.parent / 'meta', env)
        (frontend / 'cabal.project').write_text(
            f'packages: .\nindex-state: {hs.INDEX_STATE}\nallow-newer: curry-frontend:*\n' +
            'constraints: ' + ', '.join(f'{name} == {version}' for name, version in DEPS.items()) + '\n' +
            f'package curry-frontend\n  ghc-options: {" ".join(hs.FLAGS)}\n', encoding='utf-8')
        run(cabal, 'build', 'exe:curry-frontend', f'--with-compiler={compiler}',
            f'--with-hc-pkg={compiler}-pkg', f'--with-hsc2hs={ghc}/bin/wasm32-wasi-hsc2hs',
            f'--with-haddock={ghc}/bin/wasm32-wasi-haddock', '--disable-shared',
            '--disable-executable-dynamic', '--disable-library-for-ghci', '-j2', cwd=frontend, env=env)
        plan = json.loads((frontend / 'dist-newstyle/cache/plan.json').read_text())['install-plan']
        exe, = (item for item in plan if item.get('component-name') == 'exe:curry-frontend')
        with Path(exe['bin-file']).open('rb') as binary:
            if binary.read(8) != b'\0asm\x01\0\0\0':
                raise RuntimeError('Curry frontend was not built as Wasm')
        shutil.copyfile(exe['bin-file'], output / 'pakcs-frontend.wasm')
        hs.package_notices(cache, plan, output / 'notices', output / 'sources')
        hs.runtime_notices(cache, ghc, output / 'notices', output / 'sources')


def compile_base(adapt, source, native_frontend, work):
    # Precompile the bundled base library with the original frontend/backend.
    # Running this in the browser would take most of the per-run time and heap.
    native = work / 'precompile'
    shutil.copytree(source / 'lib', native / 'lib')
    shutil.copytree(source / 'src', native / 'src')
    shutil.copyfile(source / 'pakcsrc.default', native / 'pakcsrc.default')
    version = native / 'src/pakcsversion.pl'
    root = native.as_posix().replace("'", "''")
    adapt.replace(version, "buildDir('/opt/pakcs').", f"buildDir('{root}').")
    home = work / 'home'
    home.mkdir()
    env = os.environ | {'HOME': str(home), 'LC_ALL': 'C.UTF-8', 'TZ': 'UTC'}
    lib = native / 'lib'
    modules = sorted('.'.join(path.relative_to(lib).with_suffix('').parts)
                     for path in lib.rglob('*.curry'))
    run(native_frontend, '--flat', '--acy', '--no-verb', '-o', f'.curry/pakcs-{VERSION}',
        '-D__PAKCS__=306', '-Wnone', *modules, cwd=lib, env=env)
    swipl = os.environ.get('ATO_CURRY_SWIPL', 'swipl')
    if not sp.check_output([swipl, '--version'], text=True).startswith('SWI-Prolog version 9.2.9 '):
        raise RuntimeError('PAKCS staging requires native SWI-Prolog 9.2.9 (ATO_CURRY_SWIPL)')
    root_goal = f'readRcFile([]),setVerbosity(0),once(maplist(compiler:c2p,{modules!r})),halt'
    run(swipl, '-q', '-O', '-s', native / 'src/c2p.pl', '-g', root_goal, '-t', 'halt(1)', cwd=lib, env=env)
    tree = lib / '.curry' / f'pakcs-{VERSION}'
    # The SWI8+ backend branch produces identical source on SWI 9 and 10; only
    # the compatibility header is translated. Browser load still checks it.
    for module in modules:
        target = tree.joinpath(*module.split('.')).with_suffix('.pl')
        paths = ('fcy', 'fint', 'acy', 'icurry')
        if not target.is_file() or any(not target.with_suffix('.' + ext).is_file() for ext in paths):
            raise RuntimeError(f'Missing generated artifacts for {module}')
        content = target.read_bytes()
        if not content.startswith(b'%PAKCS3.6 swi9 VARIABLESHARING\n'):
            raise RuntimeError(f'Unexpected header in {target}')
        target.write_bytes(content.replace(b'%PAKCS3.6 swi9 ', b'%PAKCS3.6 swi10 ', 1))
    return lib


def stage(destination=None):
    destination = Path(destination or FRONTEND / 'public/wasm/assets/curry').resolve()
    destination.mkdir(parents=True, exist_ok=True)
    sw = load(FRONTEND / 'scripts/stage-swipl.py')
    hs = load(FRONTEND / 'scripts/stage-haskell.py')
    adapt = load(PORT / 'adapt-pakcs.py')
    cache = Path(os.environ.get('ATO_CURRY_CACHE', FRONTEND / '.next/cache/ato-curry')).resolve()
    with tempfile.TemporaryDirectory(dir=destination) as tmp:
        root = Path(tmp)
        output = root / 'output'
        (output / 'notices').mkdir(parents=True)
        (output / 'sources').mkdir()
        source, native = root / 'source-tree', root / 'native-frontend'
        for (name, (url, digest)), target in zip(ARCHIVES.items(), (source, native), strict=True):
            archive = sw.fetch(cache, name, url, digest)
            if target == source:
                shutil.copyfile(archive, output / 'sources' / name)
            unpack(archive, target)
        adapt.adapt_frontend(source / 'frontend')
        adapt.adapt_backend(source)
        compile_frontend(hs, source / 'frontend', output)
        base = compile_base(adapt, source, native / 'bin/pakcs-frontend', root)
        packed = {}
        def add(name, path):
            packed['/opt/pakcs/' + name] = base64.b64encode(path.read_bytes()).decode('ascii')
        for path in sorted((source / 'src').glob('*.pl')):
            if path.name not in ('sicstusbasics.pl', 'swibasics.pl'):
                add('src/' + path.name, path)
        for path in sorted(base.rglob('*')):
            if path.is_file() and (path.suffix in {'.curry', '.pakcs', '.pl', '.fcy', '.fint', '.acy', '.icurry'}):
                add('lib/' + path.relative_to(base).as_posix(), path)
        add('pakcsrc.default', source / 'pakcsrc.default')
        add('bootstrap.pl', PORT / 'bootstrap.pl')
        (output / 'pakcs-files.json').write_text(json.dumps(packed, separators=(',', ':')), encoding='utf-8')
        sw.stage(output / 'swipl')
        glue = output / 'swipl/swipl-web.js'
        adapt.replace(glue, 'var _emscripten_run_script=()=>{};',
                      "var _emscripten_run_script=ptr=>{if(UTF8ToString(ptr)==='ato-pakcs-frontend')Module.runPakcsFrontend(FS)};")
        for path, name in [(source / 'LICENSE', 'PAKCS.txt'), (source / 'frontend/LICENSE', 'curry-frontend.txt')]:
            shutil.copyfile(path, output / 'notices' / name)
        for path in (Path(__file__), PORT / 'adapt-pakcs.py', PORT / 'bootstrap.pl', PORT / 'README.md'):
            shutil.copyfile(path, output / 'sources' / path.name)
        for path in sorted(output.rglob('*')):
            if path.is_file():
                target = destination / path.relative_to(output)
                target.parent.mkdir(parents=True, exist_ok=True)
                path.replace(target)
    return {'curry_pakcs': {'worker': 'curry-pakcs', 'options': True}}


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('destination', nargs='?')
    print(json.dumps(stage(parser.parse_args().destination), sort_keys=True))
