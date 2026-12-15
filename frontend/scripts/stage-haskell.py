"""Build original Haskell interpreters for WASI. See wasm/haskell/README.md."""
import argparse
import fcntl
import hashlib
import json
import os
import shutil
import subprocess as sp
import tarfile
import tempfile
from pathlib import Path


FRONTEND = Path(__file__).resolve().parents[1]
PORT = FRONTEND / 'wasm' / 'haskell'
INDEX_STATE = '2026-12-03T13:56:21Z'
GHC_VERSION = '9.10.3.20260731'
SOURCES = {
    'wasi-sdk': (
        'https://github.com/haskell-wasm/ghc-wasm-bindists/releases/download/20251219T213239/wasi-sdk.tar.gz',
        'sha256', 'fa1b236d847fa6ab5abecb08b8c1807178818f68b33029845eb15157d5bdbe47'),
    'libffi-wasm': (
        'https://github.com/haskell-wasm/ghc-wasm-bindists/releases/download/20250310T060803/libffi-wasm',
        'sha256', '526f4672ef732a5d29cc560bdd19809f2149a3338f295a2ad4d9d4da38a5234b'),
    'cabal': (
        'https://downloads.haskell.org/cabal/cabal-install-3.14.2.0/cabal-install-3.14.2.0-x86_64-linux-alpine3_18.tar.xz',
        'sha512', '1eae393b3e93a36149b3c37f13794365d759a358c245b276fe5df5e62f86b879b70040ba32c7e9d8a87b0385236419255382fc7a185dc35f61b63af9de1c5238'),
    'wasm32-wasi-ghc-9.10': (
        'https://github.com/haskell-wasm/ghc-wasm-bindists/releases/download/20260731T193144/wasm32-wasi-ghc-9.10.tar.xz',
        'sha256', '3c78c2f632d516c622dac7efc7b0796322a5cdec8a7f6837bfa83495099ec5f1'),
    'meta.tgz': (
        'https://gitlab.haskell.org/haskell-wasm/ghc-wasm-meta/-/archive/4c5d059d1c5a00240a818704406ff79c003cdab2/ghc-wasm-meta-4c5d059d1c5a00240a818704406ff79c003cdab2.tar.gz',
        'sha256', 'ebd2231b7b5ccaf60b775d6a252cb05fed7f1b28ae75315c4f5b4c30d3e7a868'),
    'whitespace.tgz': (
        'https://codeload.github.com/TryItOnline/WSpace/tar.gz/5eb78c6afae9f5dd2d2012a1784f6483ec824135',
        'sha256', 'd14095559bc41412e1546dd1d39b0cf2945d3b6e418b4d3e38eaad587aa53814'),
    'nekomata.tgz': (
        'https://codeload.github.com/AlephAlpha/Nekomata/tar.gz/refs/tags/v0.8.0.0',
        'sha256', 'fa5d1cf2bd5b8dab1f479ddf0fd8cb2f9e50f567b65b2050c8ad0f82ba3c7e78'),
    'memoize-1.1.2.tar.gz': (
        'https://hackage-content.haskell.org/package/memoize-1.1.2/memoize-1.1.2.tar.gz',
        'sha256', '342d3a4066af455e910ab996039ccede32c79fc294ec729d5dd1e03f1bdfa16a'),
    'hops.tgz': (
        'https://codeload.github.com/akc/hops/tar.gz/fa5c0c731d586a50b86d2b0c08350d53769295e9',
        'sha256', '7b051cce4781680394043e3c5e4c435b40f2aded5caa41b76c41f1b7fd27fcbc'),
    'gmp-source.tar.gz': (
        'https://gitlab.haskell.org/ghc/gmp-tarballs/-/archive/01149ce3471128e9fe0feca607579981f4b64395/gmp-tarballs-01149ce3471128e9fe0feca607579981f4b64395.tar.gz',
        'sha256', 'f10101216da14bb2dd48bee833c4cb082a3f2ac911cf96add144421700ad11dc'),
    'wasi-libc.tar.gz': (
        'https://codeload.github.com/WebAssembly/wasi-libc/tar.gz/951e93b336cb',
        'sha256', '20b790355e0943deb125b43e6deb06ed785c8f54e7c884d2a9c97ffa54c8bc59'),
    'compiler-rt.txt': (
        'https://raw.githubusercontent.com/llvm/llvm-project/abacb164cdfb/compiler-rt/LICENSE.TXT',
        'sha256', '1a8f1058753f1ba890de984e48f0242a3a5c29a6a8f2ed9fd813f36985387e8d'),
    'ghc.txt': (
        'https://gitlab.haskell.org/haskell-wasm/ghc/-/raw/0762cfbd21567d7e776a9099f13079192aa7dac0/LICENSE',
        'sha256', 'e06c13b8a117652621781c15d622bd4c62c568307954f7136955b4b656d14ec1'),
    'libffi.txt': (
        'https://raw.githubusercontent.com/libffi/libffi/v3.4.7/LICENSE',
        'sha256', '67894089811f93fca47a76f85e017da6f8582d4ba0905963c6e0f1ad6df7a195'),
}
FLAGS = ('-no-rtsopts', '-with-rtsopts=-M192m', '-optl-Wl,--max-memory=268435456',
         '-optl-Wl,--strip-all')


def run(*command, env=None, cwd=None, **kwargs):
    return sp.run(command, env=env, cwd=cwd, check=True, **kwargs)


def fetch(cache, name):
    url, algorithm, expected = SOURCES[name]
    path = cache / name

    def valid(path):
        if not path.is_file():
            return False
        with path.open('rb') as stream:
            return hashlib.file_digest(stream, algorithm).hexdigest() == expected

    if not valid(path):
        with tempfile.TemporaryDirectory(dir=cache) as tmp:
            incoming = Path(tmp) / name
            run('curl', '--fail', '--location', '--silent', '--show-error', '--retry', '2',
                '--proto', '=https', '--proto-redir', '=https', '--max-time', '1800',
                '--output', incoming, url)
            if not valid(incoming):
                raise RuntimeError(f'{name} checksum mismatch')
            incoming.replace(path)
    return path


def unpack(cache, name, target, strip=False):
    archive = fetch(cache, name)
    target.mkdir(parents=True, exist_ok=True)
    run('tar', '-xf', archive, '-C', target, '--no-same-owner',
        *(['--strip-components=1'] if strip else []))
    return target


def toolchain(cache):
    root = cache / 'toolchain'
    sdk, ghc, meta = (root / name for name in ('sdk', 'ghc', 'meta'))
    cc = sdk / 'bin' / 'wasm32-wasi-clang'
    env = os.environ | {
        'PATH': str(sdk / 'bin') + os.pathsep + os.environ['PATH'],
        'CC': str(cc), 'AR': str(sdk / 'bin/llvm-ar'),
        'CROSS_EMULATOR': str(meta / 'wasm-run/wasm-run.mjs'),
        'CABAL_DIR': str(cache / 'cabal-home'), 'LC_ALL': 'C.UTF-8', 'TZ': 'UTC',
    }
    marker = root / 'relocated'
    if not marker.exists() or marker.read_text() != str(root):
        if root.exists():
            shutil.rmtree(root)
        unpack(cache, 'wasi-sdk', sdk, strip=True)
        unpack(cache, 'wasm32-wasi-ghc-9.10', ghc, strip=True)
        unpack(cache, 'meta.tgz', meta, strip=True)
        unpack(cache, 'cabal', root / 'cabal')
        with tempfile.TemporaryDirectory(dir=root) as tmp:
            run('unzip', '-q', fetch(cache, 'libffi-wasm'), '-d', tmp)
            src = Path(tmp) / 'out' / 'libffi-wasm'
            for name in ('include', 'lib'):
                shutil.copytree(src / name, sdk / 'share/wasi-sysroot' / name / 'wasm32-wasi',
                                dirs_exist_ok=True)
        # These two files have absolute paths from the bindist CI despite the
        # runtime and compiler being otherwise relocatable in place.
        for path in (ghc / 'lib/settings', ghc / 'lib/package.conf.d/system-cxx-std-lib-1.0.conf'):
            path.write_text(path.read_text().replace('/home/ghc/.ghc-wasm/wasi-sdk', str(sdk)))
        run(ghc / 'bin/wasm32-wasi-ghc-pkg', 'recache', env=env)
        marker.write_text(str(root))
    compiler = ghc / 'bin' / 'wasm32-wasi-ghc'
    result = run(compiler, '--numeric-version', env=env, capture_output=True, text=True)
    if result.stdout.strip() != GHC_VERSION:
        raise RuntimeError(f'Expected wasm32-wasi-ghc {GHC_VERSION}')
    return ghc, compiler, root / 'cabal' / 'cabal', env


def cabal_ready(cabal, meta, env):
    home = Path(env['CABAL_DIR'])
    home.mkdir(exist_ok=True)
    if not (home / 'config').exists():
        config = (meta / 'cabal.th.config').read_text()
        (home / 'config').write_text(config.replace('https://hackage.haskell.org/',
                                                     'https://hackage-content.haskell.org/')
                                      .replace('jobs: $ncpus', 'jobs: 2')
                                      .replace('shared: True', 'shared: False'))
    if not (home / 'packages/hackage.haskell.org/01-index.tar').exists():
        run(cabal, 'update', env=env)


def build_cabal(name, entry, path, output, ghc, compiler, cabal, env, packages='.'):
    cfg = path / 'cabal.project'
    cfg.write_text(f'packages: {packages}\nindex-state: {INDEX_STATE}\n\n'
                   f'package {entry}\n  ghc-options: {" ".join(FLAGS)}\n')
    flags = (f'--with-compiler={compiler}', f'--with-hc-pkg={compiler}-pkg',
             f'--with-hsc2hs={ghc}/bin/wasm32-wasi-hsc2hs',
             f'--with-haddock={ghc}/bin/wasm32-wasi-haddock', '--disable-shared',
             '--disable-executable-dynamic', '--disable-library-for-ghci', '-j2')
    run(cabal, 'build', f'exe:{entry}', *flags, env=env, cwd=path)
    plan = json.loads((path / 'dist-newstyle/cache/plan.json').read_text())['install-plan']
    executable = [item for item in plan if item.get('component-name') == 'exe:' + entry]
    if len(executable) != 1:
        raise RuntimeError(f'Expected exactly one {entry} executable in Cabal build plan')
    shutil.copyfile(executable[0]['bin-file'], output / (name + '.wasm'))
    by_id = {entry['id']: entry for entry in plan}
    closure, todo = {}, [executable[0]['id']]
    while todo:
        key = todo.pop()
        if key not in closure:
            item = closure[key] = by_id[key]
            todo.extend(item.get('depends', ()))
            todo.extend(item.get('exe-depends', ()))
    return closure.values()


def package_notices(cache, plan, notices, sources):
    for item in plan:
        source = item.get('pkg-src', {})
        if source.get('type') != 'repo-tar':
            continue
        package, version = item['pkg-name'], item['pkg-version']
        base = f'{package}-{version}'
        filename = base + '.tar.gz'
        archive = cache / 'cabal-home/packages/hackage.haskell.org' / package / version / filename
        if (sources / filename).exists():
            continue
        shutil.copyfile(archive, sources / filename)
        with tarfile.open(archive, 'r:gz') as tar:
            for member in tar.getmembers():
                name = Path(member.name)
                if (member.isfile() and name.parent.as_posix() == base and
                    name.name.upper().startswith(('LICENSE', 'COPYING', 'COPYRIGHT'))):
                    (notices / f'{base}-{name.name}').write_bytes(tar.extractfile(member).read())


def runtime_notices(cache, ghc, notices, sources):
    for path in (ghc / 'share/doc').glob('*/*/LICENSE'):
        shutil.copyfile(path, notices / (path.parent.name + '.txt'))
    for name in ('ghc.txt', 'compiler-rt.txt', 'libffi.txt'):
        shutil.copyfile(fetch(cache, name), notices / name)
    for name in ('gmp-source.tar.gz', 'wasi-libc.tar.gz'):
        shutil.copyfile(fetch(cache, name), sources / name)
    with tarfile.open(sources / 'wasi-libc.tar.gz', 'r:gz') as tar:
        for member in tar.getmembers():
            path = Path(member.name)
            if member.isfile() and (path.name.startswith('LICENSE') or path.name == 'COPYRIGHT'):
                name = ('wasi-libc-' + '-'.join(path.parts[1:])).replace('/', '-')
                (notices / name).write_bytes(tar.extractfile(member).read())
    with tarfile.open(sources / 'gmp-source.tar.gz', 'r:gz') as tar:
        inner = next(m for m in tar.getmembers() if m.name.endswith('gmp-6.3.0-nodoc.tar.xz'))
        with tarfile.open(fileobj=tar.extractfile(inner), mode='r:xz') as gmp:
            for member in gmp.getmembers():
                path = Path(member.name)
                if member.isfile() and len(path.parts) == 2 and path.name.startswith('COPYING'):
                    (notices / ('gmp-' + path.name)).write_bytes(gmp.extractfile(member).read())


def stage(destination=None):
    if os.uname().sysname != 'Linux' or os.uname().machine != 'x86_64':
        raise RuntimeError('The pinned cross compiler is for Linux x86_64')
    destination = Path(destination or FRONTEND / 'public/wasm/assets/haskell').resolve()
    destination.mkdir(parents=True, exist_ok=True)
    cache = Path(os.environ.get('ATO_HASKELL_CACHE', FRONTEND / '.next/cache/ato-haskell')).resolve()
    cache.mkdir(parents=True, exist_ok=True)
    with (cache / 'stage.lock').open('a') as lock, tempfile.TemporaryDirectory(dir=destination) as tmp:
        fcntl.flock(lock, fcntl.LOCK_EX)
        ghc, compiler, cabal, env = toolchain(cache)
        cabal_ready(cabal, ghc.parent / 'meta', env)
        root = Path(tmp)
        output = root / 'output'
        notices, sources = output / 'notices', output / 'source'
        notices.mkdir(parents=True)
        sources.mkdir()
        wspace = unpack(cache, 'whitespace.tgz', root / 'whitespace', strip=True)
        neko = unpack(cache, 'nekomata.tgz', root / 'nekomata', strip=True)
        hops = unpack(cache, 'hops.tgz', root / 'hops', strip=True)
        memoize = unpack(cache, 'memoize-1.1.2.tar.gz', root / 'memoize', strip=True)
        for path, patch in ((hops, 'hops-no-doc.patch'), (hops, 'hops-wasi.patch'),
                            (memoize, 'memoize-ghc910.patch')):
            run('patch', '--batch', '-p1', '-i', PORT / patch, cwd=path)
        run(compiler, '--make', 'main.hs', '-O1', *FLAGS,
            '-o', output / 'whitespace.wasm', env=env, cwd=wspace)
        neko_plan = build_cabal('nekomata', 'Nekomata', neko, output, ghc, compiler, cabal, env)
        hops_plan = build_cabal('hops', 'hops', hops, output, ghc, compiler, cabal, env,
                               '. ../memoize')
        package_notices(cache, (*neko_plan, *hops_plan), notices, sources)
        runtime_notices(cache, ghc, notices, sources)
        shutil.copyfile(hops / 'data/stub.db', output / 'hops-stub.db')
        shutil.copyfile(PORT / 'oeis.txt', notices / 'oeis.txt')
        shutil.copyfile(memoize / 'LICENSE', notices / 'memoize-1.1.2.txt')
        shutil.copyfile(fetch(cache, 'memoize-1.1.2.tar.gz'), sources / 'memoize-1.1.2.tar.gz')
        for name, license_path in {'whitespace': wspace / 'COPYING', 'nekomata': neko / 'LICENSE',
                                   'hops': hops / 'LICENSE'}.items():
            shutil.copyfile(license_path, notices / (name + '.txt'))
            shutil.copyfile(fetch(cache, name + '.tgz'), sources / (name + '.tgz'))
        shutil.copyfile(Path(__file__), sources / Path(__file__).name)
        for path in sorted(PORT.iterdir()):
            if path.suffix in ('.md', '.patch', '.c'):
                shutil.copyfile(path, sources / path.name)
        for directory in (notices, sources):
            installed = destination / directory.name
            installed.mkdir(exist_ok=True)
            for path in directory.iterdir():
                path.replace(installed / path.name)
        for name in ('nekomata', 'whitespace', 'hops'):
            path = output / (name + '.wasm')
            with path.open('rb') as stream:
                if stream.read(8) != b'\0asm\x01\0\0\0':
                    raise RuntimeError(f'{name} did not produce a Wasm binary')
            path.replace(destination / path.name)
        (output / 'hops-stub.db').replace(destination / 'hops-stub.db')
    return {'hops': {'worker': 'haskell-cli', 'options': True},
            'nekomata': {'worker': 'haskell-cli', 'options': True},
            'whitespace': {'worker': 'haskell-cli', 'options': False}}


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('destination', nargs='?')
    print(json.dumps(stage(parser.parse_args().destination), sort_keys=True))
