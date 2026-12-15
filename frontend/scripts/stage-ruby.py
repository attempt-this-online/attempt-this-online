"""Stage pinned browser CRuby, Brain-Flak and Labyrinth into one asset directory."""
import argparse
import gzip
import hashlib
import os
import shutil
import struct
import subprocess
import tarfile
import tempfile
from pathlib import Path


FRONTEND = Path(__file__).resolve().parents[1]
RUBY = 'ruby-3.4-wasm32-unknown-wasip1-full'
WASI = 'browser-wasi-shim-0.4.2'
BRAINFLAK = 'Brain-Flak-9665dec1bd07aadbfd5889ff742d5bec6d19d031'
LABYRINTH = 'labyrinth-d3cc04f398594549c1c85c8116ef146d461a5b6f'
SOURCES = {
    f'{RUBY}.tar.gz': (
        'https://github.com/ruby/ruby.wasm/releases/download/2.10.1/' + RUBY + '.tar.gz',
        '440f9a48a3bae258c70de610f7a78cfc56b536bdb9b81ef750f8d3918382515e',
    ),
    f'{WASI}.tar.gz': (
        'https://registry.npmjs.org/@bjorn3/browser_wasi_shim/-/browser_wasi_shim-0.4.2.tgz',
        '9c0281520d0e99f027ec7c1c79b4036c0f8168ed9bf98aba19db4737a1333782',
    ),
    f'{BRAINFLAK}.tar.gz': (
        'https://codeload.github.com/DJMcMayhem/Brain-Flak/tar.gz/9665dec1bd07aadbfd5889ff742d5bec6d19d031',
        'b9e014c96aaeb90f257fe517d309cf388ba197c51c79b416403bca81fab73762',
    ),
    f'{LABYRINTH}.tar.gz': (
        'https://codeload.github.com/m-ender/labyrinth/tar.gz/d3cc04f398594549c1c85c8116ef146d461a5b6f',
        'f3a9cc3b771e3b8733d440b820d8ad23e50f976ebab2f7d9202a75c27980a063',
    ),
}
NOTICE_DIR = FRONTEND / 'wasm' / 'ruby'


def digest(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def unpack(name, cache, work, root=None):
    artifact = f'{name}.tar.gz'
    url, sha256 = SOURCES[artifact]
    archive = cache / artifact
    if not archive.is_file() or digest(archive) != sha256:
        with tempfile.TemporaryDirectory(dir=cache) as temp:
            incoming = Path(temp) / artifact
            subprocess.run(['curl', '--fail', '--location', '--silent', '--show-error',
                            '--proto', '=https', '--proto-redir', '=https', '--max-time', '90',
                            '--output', str(incoming), url], check=True)
            if digest(incoming) != sha256:
                raise RuntimeError(f'{name} artifact checksum mismatch')
            incoming.replace(archive)
    with tarfile.open(archive, 'r:gz') as source:
        source.extractall(work, filter='data')
    return work / (root or name)


def adapt_shim(module):
    """Size argv in bytes, not JS code units (upstream 0.4.2 args_sizes_get)."""
    before = 'buf_size+=arg.length+1'
    if module.count(before) != 1:
        raise RuntimeError('WASI shim argv byte-length patch did not match exactly once')
    return module.replace(before, 'buf_size+=new TextEncoder().encode(arg).length+1')


def bundle(path, stdlib, scripts):
    """Records contain two LE u32 lengths, an absolute UTF-8 path, then bytes."""
    with path.open('wb') as file, gzip.GzipFile(filename='', fileobj=file, mode='wb', mtime=0) as stream:
        entries = [(p, '/usr/local/lib/ruby/' + p.relative_to(stdlib).as_posix())
                   for p in sorted(stdlib.rglob('*')) if p.is_file()]
        for source, install in scripts:
            entries.extend((p, f'{install}/{p.name}') for p in sorted(source.glob('*.rb')))
            entries.append((source / 'LICENSE', f'{install}/LICENSE'))
        for source, name in entries:
            if source.is_symlink():
                raise RuntimeError(f'Unexpected symlink in runtime bundle: {source}')
            encoded = name.encode('utf-8')
            data = source.read_bytes()
            if source.parent.name == BRAINFLAK and source.name in (
                'BrainFlakInterpreter.rb', 'BrainFlueueInterpreter.rb', 'ClassicInterpreter.rb', 'Interpreter.rb',
            ):
                # The only terminal dependency is in Interpreter#inspect, whose
                # existing NoMethodError rescue already supplies a 20-column fallback.
                terminal_require = b"require 'io/console'\n"
                if not data.startswith(terminal_require):
                    raise RuntimeError(f'Brain-Flak terminal adaptation did not match {source}')
                data = data.replace(terminal_require, b'# No terminal in the browser.\n', 1)
            stream.write(struct.pack('<II', len(encoded), len(data)))
            stream.write(encoded)
            stream.write(data)


def stage(destination=None):
    destination = Path(destination or FRONTEND / 'public' / 'wasm' / 'assets' / 'ruby').resolve()
    cache = Path(os.environ.get('ATO_RUBY_SOURCE_CACHE', FRONTEND / '.next' / 'cache' / 'ato-ruby'))
    cache.mkdir(parents=True, exist_ok=True)
    destination.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=destination) as temp:
        work = Path(temp)
        ruby = unpack(RUBY, cache, work) / 'usr' / 'local'
        brainflak = unpack(BRAINFLAK, cache, work)
        labyrinth = unpack(LABYRINTH, cache, work)
        shim = unpack(WASI, cache, work, root='package')
        shim_modules = ('wasi.js', 'wasi_defs.js', 'debug.js', 'fd.js', 'fs_mem.js')
        for file in shim_modules:
            text = (shim / 'dist' / file).read_text('utf-8')
            (work / file).write_text(adapt_shim(text) if file == 'wasi.js' else text, 'utf-8')
        for kind in ('MIT', 'APACHE'):
            shutil.copyfile(shim / f'LICENSE-{kind}', work / f'wasi-license-{kind}.txt')
        shutil.copyfile(ruby / 'bin' / 'ruby', work / 'ruby.wasm')
        bundle(work / 'ruby-files.bin.gz', ruby / 'lib' / 'ruby',
               [(brainflak, '/opt/brain-flak'), (labyrinth, '/opt/labyrinth')])
        for file in ('ruby-wasm-license.txt', 'ruby-wasm-notice.txt', 'ruby-license.txt'):
            shutil.copyfile(NOTICE_DIR / file, work / file)
        shutil.copyfile(brainflak / 'LICENSE', work / 'brain-flak-license.txt')
        shutil.copyfile(labyrinth / 'LICENSE', work / 'labyrinth-license.txt')
        for name in (*shim_modules, 'wasi-license-MIT.txt', 'wasi-license-APACHE.txt',
                     'ruby.wasm', 'ruby-files.bin.gz', 'ruby-wasm-license.txt',
                     'ruby-wasm-notice.txt', 'ruby-license.txt', 'brain-flak-license.txt', 'labyrinth-license.txt'):
            asset = work / name
            print(f'Staged {name} ({asset.stat().st_size} bytes, sha256:{digest(asset)})')
            asset.replace(destination / name)
    return {key: {'worker': 'ruby', 'options': True} for key in ('ruby', 'brainflak', 'labyrinth')}


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('destination', nargs='?', help='Override the asset directory')
    stage(parser.parse_args().destination)
