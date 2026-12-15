"""Stage exact Nibbles 1.01 into the assets/nibbles leaf of a static site."""
import argparse
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import re
import shutil
import subprocess as sp
import tarfile
import tempfile
import textwrap

FRONT = Path(__file__).resolve().parents[1]
PORT = FRONT / 'wasm/nibbles'
PINS = json.loads((PORT / 'sources.json').read_text())
CORE = 'Args Compile Expr FileQuoter Header Hs Ops OpsHelper Parse ParseArgs Polylib SmartList Types nibbles'.split()
LIBRARIES = {
    'dlist-1.0': ('license.md', 'Data/DList.hs Data/DList/Internal.hs'),
    'split-0.2.3.4': ('LICENSE', 'src/Data/List/Split.hs src/Data/List/Split/Internals.hs'),
    'murmur-hash-0.1.0.10': ('LICENSE', 'Data/Digest/Murmur64.hs'),
    'memoize-1.1.1': ('LICENSE', 'src/Data/Function/Memoize.hs src/Data/Function/Memoize/Class.hs src/Data/Function/Memoize/TH.hs'),
}
MEMOIZE = 'Data/Function/Memoize.hs'
RUNTIME = [MEMOIZE, 'Data/Function/Memoize/Class.hs', 'Data/List/Split.hs',
           'Data/List/Split/Internals.hs', 'Data/Digest/Murmur64.hs']


def replace(text, old, new):
    if text.count(old) != 1:
        raise ValueError(f'Expected exactly one match: {old!r}')
    return text.replace(old, new)


def download(root, name):
    path = root / name
    p = PINS[name]
    cache = os.environ.get('ATO_NIBBLES_SOURCE_CACHE')
    if cache is None:
        sp.run(['curl', '-fsSL', '--retry', '2', '--proto', '=https', '--proto-redir', '=https',
                '--max-time', '60', '-o', path, p['url']], check=True)
    else:
        directory = Path(cache).resolve()
        if not cache or directory.is_relative_to(FRONT.parent) or not directory.is_dir():
            raise ValueError('ATO_NIBBLES_SOURCE_CACHE must be a directory outside the checkout')
        source = directory / name
        if source.is_symlink() or not source.is_file():
            raise ValueError(f'Expected a regular Nibbles source archive: {source}')
        # Verify and unpack the same private snapshot, without modifying the cache.
        shutil.copyfile(source, path)
    with path.open('rb') as f:
        if hashlib.file_digest(f, 'sha256').hexdigest() != p['sha256']:
            raise ValueError(f'{name}: incorrect SHA-256')
    return tarfile.open(path, 'r:gz')


def member(tar, name):
    entry = tar.getmember(name)
    if not entry.isfile():
        raise ValueError(f'Not a regular archive member: {name}')
    return tar.extractfile(entry).read()


def unpack(root, src, notices):
    with download(root, 'release.tgz') as release, download(root, 'core.tar.gz') as git:
        git_root = git.next().name
        for name in [m + '.hs' for m in CORE] + ['README.md', 'LICENSE.txt']:
            licensed = member(git, f'{git_root}/{name}')
            if name.endswith('.hs') and licensed != member(release, f'nibbles/{name}'):
                raise ValueError(f'Git/release mismatch: {name}')
            (src / name).write_bytes(licensed)
        memo = member(release, f'nibbles/{MEMOIZE}')
        shutil.copyfile(src / 'LICENSE.txt', notices / 'Nibbles-MIT.txt')
        for pkg, (license_name, paths) in LIBRARIES.items():
            with download(root, pkg + '.tar.gz') as tar:
                (notices / (pkg + '-LICENSE.txt')).write_bytes(member(tar, f'{pkg}/{license_name}'))
                for name in paths.split():
                    rel = name.removeprefix('src/')
                    upstream = member(tar, f'{pkg}/{name}')
                    shipped = member(release, f'nibbles/{rel}')
                    if rel != MEMOIZE and upstream != shipped:
                        raise ValueError(f'Hackage/release mismatch: {rel}')
                    dest = src / rel
                    dest.parent.mkdir(parents=True, exist_ok=True)
                    dest.write_bytes(memo if rel == MEMOIZE else upstream)


def adapt(src):
    for name in ('Args', 'Compile', 'Expr', 'Ops', 'Parse'):
        path = src / (name + '.hs')
        path.write_text(replace(path.read_text(), 'import State\n', 'import Control.Monad.Trans.State.Strict\n'))
    path = src / 'Ops.hs'
    action = r'modify $ \s -> s { pdImplicitArgUsed = True }'
    path.write_text(replace(path.read_text(), action, f'({action}) :: ParseState ()'))
    path = src / 'Data/Function/Memoize/TH.hs'
    path.write_text(replace(path.read_text(), 'COMPAT_TY_VAR_BNDR(())', 'COMPAT_TY_VAR_BNDR(BndrVis)'))
    path = src / MEMOIZE
    integer = '''instance Memoizable Integer where
   memoize f = memoize (f . fromIntBase) . toIntBase
--   memoize f = integerLookup (f <$> theIntegers)

'''
    last_derive = "deriveMemoizable ''(,,,,,,,,,,,)\n"
    path.write_text(replace(replace(path.read_text(), integer, ''), last_derive, last_derive + '\n' + integer))
    # The worker, not a native child process, executes exactly what the original generator writes.
    path = src / 'nibbles.hs'
    text = replace(path.read_text(), 'import System.Process\nimport System.Exit\n', '')
    handoff = '''         when (not $ elem "-hs" ops) $
            if elem "-r" ops then runHsUnoptimized "out.hs" progArgs
            else runHs "out.hs" progArgs
'''
    text = replace(text, handoff, '')
    path.write_text(text[:text.index('\nrunHs :: String')].rstrip() + '\n')


def write_modules(src, dest):
    modules = {name: '{-# OPTIONS_GHC -w #-}\n' + (src / name).read_text() for name in RUNTIME}
    # Use what the original splices emitted. No Template Haskell or CPP process
    # is needed in the browser-hosted interpreter; select the modern base branches.
    dump = (src / MEMOIZE.replace('.hs', '.dump-splices')).read_text()
    expansions = iter(re.findall(r'  ======>\n(.*?)(?=Data/Function/Memoize.hs:|\Z)', dump, re.S))
    text = re.sub(r'^deriveMemoizable .*$', lambda _: textwrap.dedent(next(expansions)).rstrip(),
                  modules[MEMOIZE], flags=re.M)
    if next(expansions, None) is not None:
        raise ValueError('Unexpected extra memoize splices')
    for unused in ('      CPP,\n', '      TemplateHaskell,\n',
                   '  deriveMemoizable, deriveMemoizableParams, deriveMemoize,\n', 'import Data.Function.Memoize.TH\n',
                   '\n#if MIN_VERSION_base(4,16,0)\n#  define COMPAT_HAS_SOLO\n#endif\n',
                   '\n#if __GLASGOW_HASKELL__ < 710\nimport Control.Applicative\n#endif\n'):
        text = replace(text, unused, '')
    text = re.sub(r'^#(?:ifdef COMPAT_HAS_SOLO|endif)\n', '', text, flags=re.M)
    modules[MEMOIZE] = replace(text, 'import qualified Data.Tuple     as Tuple', 'import Data.Tuple (Solo(MkSolo))')
    (dest / 'modules.json').write_text(json.dumps(modules, ensure_ascii=False) + '\n')


def write_runner(dest):
    runner = (FRONT / 'public/wasm/ghchost.js').read_text()
    runner = replace(runner, "const base = './assets/ghchost/';",
                     "const base = new URL('./assets/ghchost/', self.location.href).href;")
    runner = replace(runner, "const r = await fetch(base + name);", "const r = await fetch(base + name, {redirect:'error'});")
    marker = '    const truncated = [false,false], counts = [0,0],'
    inject = '''    const dependencyResponse = await fetch('./assets/nibbles/modules.json', {redirect:'error'});
    if (!dependencyResponse.ok) throw Error(`Nibbles libraries: HTTP ${dependencyResponse.status}`);
    const modules = await dependencyResponse.json(), encoder = new TextEncoder();
    for (const name of MODULES) {
      let branch = rootfs.dir;
      const parts = name.split('/');
      for (const key of parts.slice(0,-1)) {
        if (!branch.contents.has(key)) branch.contents.set(key,new Directory([]));
        branch = branch.contents.get(key);
      }
      if (typeof modules[name] !== 'string') throw Error(`Missing Nibbles source module: ${name}`);
      branch.contents.set(parts.at(-1),new File(encoder.encode(modules[name])));
    }
    const { truncated, counts } = data;
    const'''.replace('MODULES', json.dumps(RUNTIME))
    (dest / 'ghc-runner.js').write_text(replace(runner, marker, inject))


def stage(destination, cache=None):
    destination = Path(destination).resolve()
    if destination.exists() and (not destination.is_dir() or any(destination.iterdir())):
        raise ValueError('Choose a new or empty assets/nibbles directory')
    if not (destination.parent / 'ghchost/index.json').is_file():
        raise ValueError('Stage sibling assets/ghchost first')
    cache = Path(cache or os.environ.get('ATO_HASKELL_CACHE', FRONT / '.next/cache/ato-haskell')).resolve()
    tool = cache / 'toolchain'
    ghc = tool / 'ghc'
    cc = ghc / 'bin/wasm32-wasi-ghc'
    env = os.environ | {'PATH': str(tool / 'sdk/bin') + os.pathsep + os.environ['PATH']}
    if sp.check_output([cc, '--numeric-version'], text=True, env=env).strip() != '9.10.3.20260731':
        raise ValueError('Expected the relocated stage-haskell toolchain')
    support = importlib.util.spec_from_file_location('ato_stage_haskell', Path(__file__).with_name('stage-haskell.py'))
    haskell = importlib.util.module_from_spec(support)
    support.loader.exec_module(haskell)
    destination.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=destination.parent) as tmp:
        root = Path(tmp)
        dest = root / 'assets'
        src = root / 'build'
        notices, sources = dest / 'notices', dest / 'source'
        for path in (src, notices, sources):
            path.mkdir(parents=True)
        unpack(root, src, notices)
        adapt(src)
        for p in src.rglob('*'):
            if p.is_file():
                out = sources / 'nibbles-1.01-patched' / p.relative_to(src)
                out.parent.mkdir(parents=True, exist_ok=True)
                shutil.copyfile(p, out)
        common = [cc, '--make', 'nibbles.hs', '-O0', '-w']
        # Executable-only linker flags are incompatible with Wasm TH dylibs.
        sp.run([*common, '-no-link', '-ddump-splices', '-ddump-to-file'], cwd=src, env=env, check=True)
        sp.run([*common, *haskell.FLAGS, '-o', dest / 'nibbles.wasm'], cwd=src, env=env, check=True)
        write_modules(src, dest)
        write_runner(dest)
        haskell.runtime_notices(cache, ghc, notices, sources)
        shutil.copyfile(FRONT / 'wasm/ghchost/notices/libffi-wasm.txt', notices / 'libffi-wasm.txt')
        for name in ('README.md', 'sources.json'):
            shutil.copyfile(PORT / name, sources / name)
        shutil.copyfile(__file__, sources / Path(__file__).name)
        dest.rename(destination)
    return {'nibbles': {'worker': 'nibbles', 'options': True}}


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('destination', type=Path)
    parser.add_argument('--haskell-cache', type=Path, default=Path(os.environ.get(
        'ATO_HASKELL_CACHE', FRONT / '.next/cache/ato-haskell')))
    args = parser.parse_args()
    print(stage(args.destination.resolve(), args.haskell_cache.resolve()))
