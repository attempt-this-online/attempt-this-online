"""Build the offline upstream Elm 0.19.1 compiler, dependencies, and elm-line wrapper."""
import argparse
import base64
import fcntl
import json
import os
import runpy
import shutil
import struct
import tempfile
from pathlib import Path


FRONTEND = Path(__file__).resolve().parents[1]
PORT = FRONTEND / 'wasm/elm'
SOURCES = {
    'compiler.tgz': (
        'https://codeload.github.com/elm/compiler/tar.gz/refs/tags/0.19.1',
        'sha256', 'aa161caca775cef1bbb04bcdeb4471d3aabcf87b6d9d9d5b0d62d3052e8250b1'),
    'elm-line.tgz': (
        'https://registry.npmjs.org/elm-line/-/elm-line-1.1.0.tgz',
        'sha256', '400b5f4d4906e8f975974b62bdaa6ea0bd1eeef2babd65fb05999c6ca97a2e4f'),
    'elm-browser-1.0.2.tgz': (
        'https://codeload.github.com/elm/browser/tar.gz/refs/tags/1.0.2',
        'sha256', '23f41491d325afc72649d512741fb8173725014c93e482d25bab3325555a4f59'),
    'elm-bytes-1.0.8.tgz': (
        'https://codeload.github.com/elm/bytes/tar.gz/refs/tags/1.0.8',
        'sha256', '922f3526e3b430e947d1d2eac5965e4caae625013649de2f657d4f258a5bdc0b'),
    'elm-core-1.0.5.tgz': (
        'https://codeload.github.com/elm/core/tar.gz/refs/tags/1.0.5',
        'sha256', '6e37b11c88c89a68d19d0c7625f1ef39ed70c59e443def95e4de98d6748c80a7'),
    'elm-file-1.0.5.tgz': (
        'https://codeload.github.com/elm/file/tar.gz/refs/tags/1.0.5',
        'sha256', 'c85b4025e12c1bf2dee9e4d853459ead7d1fa917304adfa2af27d116c86292e6'),
    'elm-html-1.0.0.tgz': (
        'https://codeload.github.com/elm/html/tar.gz/refs/tags/1.0.0',
        'sha256', '73b885e0a3d2f9781b1c9bbcc1ee9ac032f503f5ef46a27da3ba617cebbf6fd8'),
    'elm-http-2.0.0.tgz': (
        'https://codeload.github.com/elm/http/tar.gz/refs/tags/2.0.0',
        'sha256', '619bc23d7753bc172016ea764233dd7dfded1d919263c41b59885c5bcdd10b01'),
    'elm-json-1.1.3.tgz': (
        'https://codeload.github.com/elm/json/tar.gz/refs/tags/1.1.3',
        'sha256', 'd0635f33137e4ad3fc323f96ba280e45dc41afa51076c53d9f04fd92c2cf5c4e'),
    'elm-time-1.0.0.tgz': (
        'https://codeload.github.com/elm/time/tar.gz/refs/tags/1.0.0',
        'sha256', 'e18bca487adec67bfe4043a33b975d81527a7732377050d0421dd86d503c906d'),
    'elm-url-1.0.0.tgz': (
        'https://codeload.github.com/elm/url/tar.gz/refs/tags/1.0.0',
        'sha256', '840e9d45d8a9bd64a7f76421a1de2518e02c7cbea7ed42efd380b4e875e9682b'),
    'elm-virtual-dom-1.0.3.tgz': (
        'https://codeload.github.com/elm/virtual-dom/tar.gz/refs/tags/1.0.3',
        'sha256', '9b602e4f0b3ec65246017dba767cfa7387064b06583c854e695d982ffa456bfb'),
}
PROJECT = '/ATO/context'
PACKAGES = '/ATO/elm-home/0.19.1/packages'
CONSTRAINTS = {
    'ansi-terminal': '1.0.2',
    'ansi-terminal-types': '0.11.5',
    'ansi-wl-pprint': '0.6.9',
    'edit-distance': '0.2.2.1',
    'language-glsl': '0.3.0',
    'prettyclass': '1.0.0.0',
    'utf8-string': '1.0.2',
}


def registry_blob(packages):
    """Elm 0.19.1's Binary (Registry, Map, Name, KnownVersions, Version).

    Int and collection lengths are signed big-endian Int64 even on wasm32.
    Each package has just the version pinned in elm-line's project manifest.
    """
    result = bytearray(struct.pack('>qq', len(packages), len(packages)))
    for key, version in sorted(packages.items()):
        for part in key.split('/'):
            name = part.encode('ascii')
            result += bytes([len(name)]) + name
        result += bytes(map(int, version.split('.'))) + struct.pack('>q', 0)
    return bytes(result)


def package_archive(cache, scratch, output, haskell):
    unpack, fetch = haskell['unpack'], haskell['fetch']
    notices, sources = output / 'notices', output / 'source'
    cli = unpack(cache, 'elm-line.tgz', scratch / 'elm-line', strip=True)
    shutil.copyfile(fetch(cache, 'elm-line.tgz'), sources / 'elm-line.tgz')
    config = (cli / 'elm.json').read_bytes()
    deps = json.loads(config)['dependencies']
    packages = deps['direct'] | deps['indirect']
    files = {
        f'{PROJECT}/elm.json': config,
        f'{PROJECT}/src/Interact.elm': (cli / 'src/Interact.elm').read_bytes(),
        f'{PACKAGES}/registry.dat': registry_blob(packages),
    }
    for key, version in sorted(packages.items()):
        label = f"{key.replace('/', '-')}-{version}"
        name = f'{label}.tgz'
        pkg = unpack(cache, name, scratch / label, strip=True)
        shutil.copyfile(fetch(cache, name), sources / name)
        for notice in sorted(pkg.glob('LICENSE*')):
            shutil.copyfile(notice, notices / (label + '-' + notice.name))
        prefix = f'{PACKAGES}/{key}/{version}'
        for path in [pkg / 'elm.json', *sorted((pkg / 'src').rglob('*'))]:
            if path.is_file():
                files[f'{prefix}/{path.relative_to(pkg).as_posix()}'] = path.read_bytes()
    archive = [[k, base64.b64encode(v).decode('ascii')] for k, v in sorted(files.items())]
    (output / 'packages.json').write_text(json.dumps(archive, separators=(',', ':')))


def stage(destination=None):
    if os.uname().sysname != 'Linux' or os.uname().machine != 'x86_64':
        raise RuntimeError('The pinned cross compiler is for Linux x86_64')
    destination = Path(destination or FRONTEND / 'public/wasm/assets/elm').resolve()
    destination.mkdir(parents=True, exist_ok=True)
    cache = Path(os.environ.get('ATO_HASKELL_CACHE', FRONTEND / '.next/cache/ato-haskell')).resolve()
    cache.mkdir(parents=True, exist_ok=True)
    hs = runpy.run_path(str(FRONTEND / 'scripts/stage-haskell.py'))
    hs['SOURCES'].update(SOURCES)
    with (cache / 'stage.lock').open('a') as lock, tempfile.TemporaryDirectory(dir=destination) as tmp:
        fcntl.flock(lock, fcntl.LOCK_EX)
        scratch = Path(tmp)
        output = scratch / 'output'
        notices, sources = output / 'notices', output / 'source'
        notices.mkdir(parents=True)
        sources.mkdir()
        compiler_source = hs['unpack'](cache, 'compiler.tgz', scratch / 'compiler', strip=True)
        hs['run']('patch', '--batch', '-p1', '-i', PORT / 'elm-wasi.patch', cwd=compiler_source)
        project = compiler_source / 'cabal.project.local'
        project.write_text('constraints:\n  ' + ',\n  '.join(f'{k} == {v}' for k, v in CONSTRAINTS.items()) + '\n')
        ghc, compiler, cabal, env = hs['toolchain'](cache)
        hs['cabal_ready'](cabal, ghc.parent / 'meta', env)
        plan = list(hs['build_cabal']('elm-0.19.1', 'elm', compiler_source, output, ghc, compiler, cabal, env))
        hs['package_notices'](cache, plan, notices, sources)
        hs['runtime_notices'](cache, ghc, notices, sources)
        shutil.copyfile(compiler_source / 'LICENSE', notices / 'elm-compiler.txt')
        shutil.copyfile(PORT / 'elm-line.txt', notices / 'elm-line.txt')
        shutil.copyfile(hs['fetch'](cache, 'compiler.tgz'), sources / 'elm-0.19.1.tgz')
        shutil.copyfile(Path(__file__), sources / Path(__file__).name)
        for name in ('README.md', 'elm-wasi.patch'):
            shutil.copyfile(PORT / name, sources / name)
        package_archive(cache, scratch, output, hs)
        with (output / 'elm-0.19.1.wasm').open('rb') as binary:
            if binary.read(8) != b'\0asm\x01\0\0\0':
                raise RuntimeError('Elm cross compiler did not produce a Wasm binary')
        for directory in (notices, sources):
            installed = destination / directory.name
            installed.mkdir(exist_ok=True)
            for path in directory.iterdir():
                path.replace(installed / path.name)
        for name in ('elm-0.19.1.wasm', 'packages.json'):
            (output / name).replace(destination / name)
    return {'elm': {'worker': 'elm-cli', 'options': True}}


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('destination', nargs='?')
    print(json.dumps(stage(parser.parse_args().destination), sort_keys=True))
