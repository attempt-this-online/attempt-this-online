"""Stage pinned browser assets and the registry used by Next and the smoke tests."""
import hashlib
import importlib.util
from graphlib import TopologicalSorter
import json
import os
import re
import shutil
import subprocess
import tarfile
import tempfile
from pathlib import Path, PurePosixPath
from urllib.parse import urlparse

FRONTEND = Path(__file__).resolve().parents[1]
VERSION = '0.27.7'
ASSETS = FRONTEND / 'public' / 'wasm' / 'assets'
RECIPES = FRONTEND / 'wasm' / 'recipes'
REGISTRY = FRONTEND / 'lib' / 'wasm-runtimes.generated.json'
PYO = 'pyodide-' + VERSION
CACHED = Path(os.environ.get('ATO_PYODIDE_CACHE', FRONTEND / '.next' / 'cache' / 'ato-wasm'))
PYODIDE_PACKAGES = {'sympy', 'mpmath', 'regex', 'brotli', 'more-itertools', 'lzma', 'numpy1'}
# These have missing or conflicting upstream grants; do not include by default.
LICENSE_REVIEW = {'backhand', 'flip', 'minigolf'}


def digest(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def fetch(url, sha256):
    if urlparse(url).scheme != 'https' or not re.fullmatch('[a-f0-9]{64}', sha256):
        raise ValueError(f'Expected an HTTPS URL and SHA-256 pin: {url}')
    CACHED.mkdir(parents=True, exist_ok=True)
    cached = CACHED / sha256
    if cached.is_file() and digest(cached) == sha256:
        return cached
    with tempfile.TemporaryDirectory(dir=CACHED) as temp:
        download = Path(temp) / 'download'
        subprocess.run(['curl', '--fail', '--location', '--silent', '--show-error',
                        '--proto', '=https', '--proto-redir', '=https',
                        '--retry', '2', '--max-time', '60', '--output', str(download), url], check=True)
        actual = digest(download)
        if actual != sha256:
            raise ValueError(f'Checksum mismatch for {url}: {actual}')
        download.replace(cached)
    return cached


def relative_path(name):
    path = PurePosixPath(name)
    return bool(path.parts) and not path.is_absolute() and '..' not in path.parts and '\\' not in name


def pack_source(archive, prefix, includes, dest, existing, mount=''):
    if not relative_path(prefix) or not prefix.endswith('/'):
        raise ValueError(f'Invalid archive prefix: {prefix}')
    if not includes or not all(relative_path(name) for name in includes):
        raise ValueError(f'Invalid source selection: {includes}')
    names = set()
    with tarfile.open(archive, 'r:*') as source:
        for item in source:
            if not item.name.startswith(prefix):
                continue
            name = item.name[len(prefix):]
            if not item.isfile() or not any(name.startswith(p) if p.endswith('/') else name == p for p in includes):
                continue
            if not relative_path(name) or mount + name in existing:
                raise ValueError(f'Unsafe or duplicate archive entry: {name}')
            info = tarfile.TarInfo(mount + name)
            info.size = item.size
            with source.extractfile(item) as stream:
                dest.addfile(info, stream)
            names.add(name)
            existing.add(mount + name)
    for path in includes:
        if not any(n.startswith(path) if path.endswith('/') else n == path for n in names):
            raise ValueError(f'Missing source selection: {path}')
    return names


def stage_python_recipes(destination, catalog):
    registry = {}
    packages_needed = set()
    for path in sorted(RECIPES.glob('*.json')):
        language = path.stem
        if not re.fullmatch('[a-z0-9_]+', language) or language not in catalog:
            raise ValueError(f'Unknown ATO language: {language}')
        if language in LICENSE_REVIEW and os.getenv('ATO_WASM_EXPERIMENTAL') != '1':
            continue
        recipe = json.loads(path.read_text())
        source = recipe.get('source')
        packages = recipe.get('packages', [])
        if not set(packages) <= PYODIDE_PACKAGES:
            raise ValueError(f'Unsupported Pyodide package in {path.name}')
        shims = recipe.get('shims', [])
        if not set(shims) <= {'readline'}:
            raise ValueError(f'Unsupported Pyodide shim in {path.name}')
        cwd = recipe.get('cwd', '/ATO/context')
        if cwd not in ('/ATO', '/ATO/context'):
            raise ValueError(f'Unsupported cwd: {cwd}')
        options = recipe.get('options', False)
        entry = recipe['entry']
        argv = entry.get('argv', [])
        if not isinstance(options, bool) or any(arg in ('{options}', '{options:f}') for arg in argv) != options:
            raise ValueError(f'Options flag must match argv template in {path.name}')
        if len({'script', 'module', 'callable'} & entry.keys()) != 1:
            raise ValueError(f'Expected exactly one Python entry point in {path.name}')
        if 'module' in entry and not re.fullmatch(r'[A-Za-z_]\w*(\.[A-Za-z_]\w*)*', entry['module']):
            raise ValueError(f'Invalid module in {path.name}')
        if 'callable' in entry and not re.fullmatch(r'[A-Za-z_]\w*(\.[A-Za-z_]\w*)*:[A-Za-z_]\w*', entry['callable']):
            raise ValueError(f'Invalid callable in {path.name}')
        archive = None
        if source:
            archive = f'{language}.tar'
            with tarfile.open(destination / archive, 'w') as dest:
                existing = set()
                names = pack_source(fetch(source['url'], source['sha256']), source['prefix'],
                                    recipe['include'], dest, existing)
                for index, dep in enumerate(recipe.get('dependencies', [])):
                    pack_source(fetch(dep['url'], dep['sha256']), dep['prefix'], dep['include'],
                                dest, existing, f'_dep/{index}/')
            if 'script' in entry and entry['script'] not in names:
                raise ValueError(f'Missing entry script in {path.name}')
        elif entry.get('script') != '{code}':
            raise ValueError(f'No source for entry point in {path.name}')
        packages_needed.update(packages)
        registry[language] = {'worker': PYO, 'options': options,
                              'recipe': {'archive': archive, 'packages': ['numpy' if p == 'numpy1' else p for p in packages], 'paths': [f'/ato-source/_dep/{i}' for i, _ in enumerate(recipe.get('dependencies', []))], 'shims': shims, 'cwd': cwd, 'entry': entry}}
    return registry, packages_needed


def stage_pyodide_packages(stage, requested):
    lockfile = stage / 'pyodide-lock.json'
    data = json.loads(lockfile.read_text())
    wheel_index = data['packages']
    source_versions = {}
    if 'numpy1' in requested:
        # Vyxal 2.x declares NumPy <2. Both Pyodide releases use the same
        # 2024_0 ABI and cp312; keep the exact 1.x wheel from Pyodide 0.26.4.
        assert data['info']['abi_version'] == '2024_0'
        wheel_index['numpy'] = {**wheel_index['numpy'],
            'version': '1.26.4',
            'file_name': 'numpy-1.26.4-cp312-cp312-pyodide_2024_0_wasm32.whl',
            'sha256': '4a2f5303a88a0747c5e6c80701e0ff4ff5667e487c0c9f9c73875e4d88f4cf9a'}
        source_versions['numpy'] = '0.26.4'
        requested = (requested - {'numpy1'}) | {'numpy'}
        lockfile.write_text(json.dumps(data))
    visited = set()
    pending = list(requested)
    while pending:
        name = pending.pop()
        if name in visited:
            continue
        package = wheel_index[name]
        filename = package['file_name']
        shutil.copyfile(fetch(f'https://cdn.jsdelivr.net/pyodide/v{source_versions.get(name, VERSION)}/full/{filename}', package['sha256']),
                        stage / filename)
        visited.add(name)
        pending.extend(package['depends'])


def native_stage(script, destination):
    path = FRONTEND / 'scripts' / script
    spec = importlib.util.spec_from_file_location(path.stem, path)
    native = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(native)
    return native.stage(destination)


def stage_native_runtimes(temp, registry):
    if os.getenv('ATO_WASM_NATIVE') == '1':
        registry.update(native_stage('stage-native.py', temp))
    if os.getenv('ATO_WASM_LUA') == '1':
        registry.update(native_stage('stage-lua.py', temp / 'native-lua'))


def optional_profiles():
    return {path.stem.removeprefix('stage-'): path.name
                for path in (FRONTEND / 'scripts').glob('stage-*.py')
                if path.stem not in {'stage-wasm', 'stage-native', 'stage-lua'}}


def validate_asset_root():
    # Next exports everything under public/, not just registered runtimes.
    allowed_dirs = {*optional_profiles(), PYO, 'native-lua'}
    if ASSETS.is_symlink():
        raise ValueError(f'Asset root must not be a symlink: {ASSETS}')
    if not ASSETS.exists():
        return
    for path in ASSETS.iterdir():
        if not path.is_symlink() and (
            (path.name in allowed_dirs and path.is_dir()) or
            (path.name == 'native-brainfuck.wasm' and path.is_file())
        ):
            continue
        raise ValueError(f'Unexpected file in staged asset root: {path.name}; use a clean checkout')


HELD_PROFILES = {'legacymes', 'husk-private', 'j-uby-private', 'chapel-private'}


def require_private_checkout():
    root = FRONTEND.parent.resolve()
    requested = os.getenv('ATO_PRIVATE_BUILD_ROOT')
    marker = root / '.ato-private-build'
    magic = b'ATO private build; do not deploy\n'
    if (os.getenv('ATO_WASM_EXPERIMENTAL') != '1' or not requested
            or Path(requested).resolve() != root or marker.is_symlink() or not marker.is_file()
            or marker.stat().st_size != len(magic) or marker.read_bytes() != magic):
        raise ValueError('Held runtime profiles require a marked private checkout (ATO_PRIVATE_BUILD_ROOT)')


def stage_profile(name, script, destination):
    if name != 'legacymes':
        return native_stage(script, destination)
    # The standalone Funky2 stager must never receive a checkout path. Only
    # the explicit private export may import its narrowly scoped output leaf.
    with tempfile.TemporaryDirectory(prefix='ato-funky2-private-') as scratch:
        private = Path(scratch) / 'assets'
        entries = native_stage(script, private)
        bundle = private / 'funky2'
        if (set(private.iterdir()) != {bundle} or bundle.is_symlink() or not bundle.is_dir() or any(
                path.is_symlink() or not (path.is_dir() or path.is_file()) for path in bundle.rglob('*'))):
            raise ValueError('Unexpected Funky2 private asset tree')
        shutil.copytree(bundle, destination / 'funky2')
        return entries


def selected_profiles():
    return {name.strip() for name in os.getenv('ATO_WASM_PORTS', '').split(',') if name.strip()}


def stage_optional_profiles(temp, registry, catalog):
    profiles = optional_profiles()
    selected = selected_profiles()
    unknown = selected - profiles.keys()
    if unknown:
        raise ValueError(f'Unknown ATO_WASM_PORTS profiles: {", ".join(sorted(unknown))}')
    if HELD_PROFILES & selected:
        require_private_checkout()
    if {'jvm', 'jvmmore', 'scala', 'kotlin'} & selected and os.getenv('ATO_WASM_EXPERIMENTAL') != '1':
        raise ValueError('The JVM previews are local-only; set ATO_WASM_EXPERIMENTAL=1 to test them')
    if {'raku', 'julia', 'ktye'} & selected and os.getenv('ATO_WASM_EXPERIMENTAL') != '1':
        raise ValueError('Raku, Julia, and Ktye are local-only experimental profiles (ATO_WASM_EXPERIMENTAL=1)')
    if 'scala3-js' in selected and os.getenv('ATO_WASM_EXPERIMENTAL') != '1':
        raise ValueError('Scala.js asset staging is local-only pending release review (ATO_WASM_EXPERIMENTAL=1)')
    dependencies = {'yaml': 'wasi', 'nim': 'clang', 'cognate': 'clang',
                    'jvmmore': 'jvm', 'scala': 'jvm', 'kotlin': 'jvm',
                    'kics': 'ghchost', 'nibbles': 'ghchost', 'objc': 'gxx',
                    'husk-private': 'ghchost', 'j-uby-private': 'ruby'}
    for profile, dependency in dependencies.items():
        if profile in selected and dependency not in selected:
            raise ValueError(f'The {profile} profile requires the {dependency} profile')
    order = TopologicalSorter({name: [dependencies[name]] if name in dependencies else []
                                for name in sorted(selected)}).static_order()
    for name in order:
        assets = temp / name
        assets.mkdir()
        entries = stage_profile(name, profiles[name], assets)
        if not isinstance(entries, dict) or not entries:
            raise ValueError(f'{name}: stage must return runtime entries')
        for language, runtime in entries.items():
            worker = runtime.get('worker', '')
            if language in registry or language not in catalog:
                raise ValueError(f'{name}: duplicate or unknown language {language}')
            if not re.fullmatch(r'[A-Za-z0-9_-]+', worker) or not (ASSETS.parent / (worker + '.js')).is_file():
                raise ValueError(f'{name}: missing worker {worker}')
            if not isinstance(runtime.get('options'), bool):
                raise ValueError(f'{name}: missing options policy for {language}')
        registry.update(entries)

    # Keep completed assets available to dependent stagers in the same private
    # tree. Only replace public optional profiles once all of them succeeded.
    for name in sorted(profiles):
        target = ASSETS / name
        if target.is_dir():
            shutil.rmtree(target)
        if name in selected:
            (temp / name).rename(target)


def stage_pyodide(stage, catalog):
    stage.mkdir()
    archive = fetch(f'https://registry.npmjs.org/pyodide/-/pyodide-{VERSION}.tgz',
                    '89d5d952675eb08e11286e52c7238f1248ce71726e896db9703e73bef23dc343')
    with tarfile.open(archive) as source:
        for name in ('pyodide.js', 'pyodide.asm.js', 'pyodide.asm.wasm',
                     'pyodide-lock.json', 'python_stdlib.zip'):
            with source.extractfile(f'package/{name}') as src, (stage / name).open('wb') as dst:
                shutil.copyfileobj(src, dst)
    for name, url, sha256 in (
        ('LICENSE-Pyodide.txt',
         'https://raw.githubusercontent.com/pyodide/pyodide/0.27.7/LICENSE',
         '1f256ecad192880510e84ad60474eab7589218784b9a50bc7ceee34c2b91f1d5'),
        ('LICENSE-CPython.txt',
         'https://raw.githubusercontent.com/python/cpython/v3.12.7/LICENSE',
         '3b2f81fe21d181c499c59a256c8e1968455d6689d269aa85373bfb6af41da3bf'),
    ):
        shutil.copyfile(fetch(url, sha256), stage / name)
    registry, packages = stage_python_recipes(stage, catalog)
    stage_pyodide_packages(stage, packages)
    return registry


def python_enabled():
    value = os.getenv('ATO_WASM_PYTHON', '1')
    if value not in {'0', '1'}:
        raise ValueError('ATO_WASM_PYTHON must be 0 or 1')
    if value == '0':
        selected = {name.strip() for name in os.getenv('ATO_WASM_PORTS', '').split(',')}
        if {'aheui', 'yaml'} & selected:
            raise ValueError('aheui and yaml require the Pyodide assets (ATO_WASM_PYTHON=1)')
    return value == '1'


def main():
    if HELD_PROFILES & selected_profiles():
        require_private_checkout()
    validate_asset_root()
    enabled = python_enabled()
    ASSETS.mkdir(parents=True, exist_ok=True)
    catalog = json.loads((FRONTEND.parent / 'languages.json').read_text())
    with tempfile.TemporaryDirectory(dir=ASSETS) as temp:
        stage = Path(temp) / PYO
        registry = stage_pyodide(stage, catalog) if enabled else {}
        stage_native_runtimes(Path(temp), registry)
        stage_optional_profiles(Path(temp), registry, catalog)
        # A failed optional stager must not delete or replace native assets
        # belonging to the previous registry, or retain stale Lua files.
        for name in (PYO, 'native-lua', 'native-brainfuck.wasm'):
            dest = ASSETS / name
            if dest.is_dir():
                shutil.rmtree(dest)
            else:
                dest.unlink(missing_ok=True)
            pending = Path(temp) / name
            if pending.exists():
                pending.rename(dest)
        output = Path(temp) / 'registry.json'
        output.write_text(json.dumps(registry, indent=2, sort_keys=True) + '\n')
        output.replace(REGISTRY)


if __name__ == '__main__':
    main()
