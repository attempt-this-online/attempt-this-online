"""Stage the pinned upstream R Wasm executable, adapted for an offline CLI worker."""
import argparse
import gzip
import hashlib
import json
import os
import re
import shutil
import struct
import subprocess
import tarfile
import tempfile
from pathlib import Path


FRONTEND = Path(__file__).resolve().parents[1]
VERSION = '0.6.1'
ARCHIVE = f'webr-{VERSION}.tgz'
URL = f'https://registry.npmjs.org/webr/-/{ARCHIVE}'
SHA256 = 'f9b59c8e179f2348110d74c6422f672912ada2df27ce32a902bfb4f3610de89b'


def digest(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def download(cache):
    path = cache / ARCHIVE
    if not path.is_file() or digest(path) != SHA256:
        with tempfile.TemporaryDirectory(dir=cache) as directory:
            incoming = Path(directory) / ARCHIVE
            subprocess.run(['curl', '--fail', '--location', '--silent', '--show-error',
                            '--proto', '=https', '--proto-redir', '=https', '--max-time', '90',
                            '--output', str(incoming), URL], check=True)
            if digest(incoming) != SHA256:
                raise RuntimeError('WebR archive checksum mismatch')
            incoming.replace(path)
    return path


def adapt_glue(text):
    def replace_one(pattern, replacement):
        nonlocal text
        text, count = re.subn(pattern, lambda _: replacement, text)
        if count != 1:
            raise RuntimeError(f'Unexpected WebR glue for {pattern}: {count} matches')

    # The upstream browser host exposes Javascript evaluation from R and even
    # implements URL connections by generating JS strings. Do not execute them.
    for suffix, signature in (('', 'vp'), ('_int', 'ip'), ('_string', 'pp')):
        symbol = f'_emscripten_run_script{suffix}'
        replace_one(fr'var {symbol}=.*?;{symbol}\.sig="{signature}";',
                    f'var {symbol}=()=>Module.rejectHostEval();{symbol}.sig="{signature}";')

    # Emscripten side modules can embed JS sections. Read only trusted bytes
    # captured before R starts; never compile a side module from the writable FS.
    replace_one(r'function loadLibData\(\)\{.*?\}function getExports\(\)\{var preloaded=.*?\}if\(flags.loadAsync\)',
                'function loadLibData(){return Module.readBundledLibrary(libName, flags.loadAsync)}'
                'function getExports(){if(flags.loadAsync)')
    # Reject unexpected library names before creating a DSO cache entry.
    replace_one(r'localScope,handle\)\{var dso=LDSO.loadedLibsByName\[libName\];',
                'localScope,handle){if(!Module.hasBundledLibrary(libName))'
                'throw new Error("Only bundled R libraries can be loaded");'
                'var dso=LDSO.loadedLibsByName[libName];')

    # R's normal shutdown calls rm for its own temp directory. The dedicated
    # worker drops the entire FS on exit; acknowledge this exact cleanup only.
    replace_one(r'var __emscripten_system=.*?;__emscripten_system\.sig="ip";',
                'var __emscripten_system=command=>command && '
                'Module.isSessionCleanup(UTF8ToString(command)) ? 0 : command ? -52 : 0;'
                '__emscripten_system.sig="ip";')
    # Pass the same no-credentials, fixed-path loader to every Wasm asset fetch.
    replace_one(r'fetch\(binaryFile,\{credentials:"same-origin"\}\)', 'Module.fetchAsset(binaryFile)')
    replace_one(r'fetch\(url,\{credentials:"same-origin"\}\)', 'Module.fetchAsset(url)')
    return text


def extras(dist, path):
    """Materialize parallel, an R base-recommended package omitted from embedded R.wasm."""
    prefix = 'usr/lib/R/library/parallel'
    metadata = json.loads((dist / 'vfs' / f'{prefix}.js.metadata').read_text('utf-8'))
    data = gzip.decompress((dist / 'vfs' / f'{prefix}.data.gz').read_bytes())
    if len(data) != metadata['remote_package_size']:
        raise RuntimeError('Wrong size for WebR parallel package')
    with path.open('wb') as file, gzip.GzipFile(filename='', fileobj=file, mode='wb', mtime=0) as stream:
        for entry in metadata['files']:
            relative = entry['filename']
            if not relative.startswith('/') or '..' in relative.split('/'):
                raise RuntimeError('Unexpected path in WebR VFS metadata')
            name = ('/' + prefix + relative).encode('utf-8')
            start, end = entry['start'], entry['end']
            if not 0 <= start <= end <= len(data):
                raise RuntimeError('Unexpected bounds in WebR VFS metadata')
            stream.write(struct.pack('<II', len(name), end - start))
            stream.write(name)
            stream.write(data[start:end])


def stage(destination=None):
    destination = Path(destination or FRONTEND / 'public' / 'wasm' / 'assets' / 'webr').resolve()
    cache = Path(os.environ.get('ATO_WEBR_SOURCE_CACHE', FRONTEND / '.next/cache/ato-webr'))
    cache.mkdir(parents=True, exist_ok=True)
    destination.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=destination) as directory:
        work = Path(directory)
        with tarfile.open(download(cache), 'r:gz') as archive:
            archive.extractall(work, filter='data')
        dist = work / 'package/dist'
        (work / 'R.js').write_text(adapt_glue((dist / 'R.js').read_text('utf-8')), 'utf-8')
        extras(dist, work / 'parallel.bin.gz')
        artifacts = [work / 'R.js', work / 'parallel.bin.gz', *(dist / name for name in (
            'R.wasm', 'libRblas.so', 'libRlapack.so',
        ))]
        for source, name in ((work / 'package/LICENSE.md', 'webr-license.md'),
                             (FRONTEND / 'wasm/webr/README.md', 'webr-notice.md')):
            shutil.copyfile(source, work / name)
            artifacts.append(work / name)
        for asset in artifacts:
            print(f'Staged {asset.name} ({asset.stat().st_size} bytes, sha256:{digest(asset)})')
            asset.replace(destination / asset.name)
    return {'r': {'worker': 'webr', 'options': True}}


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('destination', nargs='?')
    print(stage(parser.parse_args().destination))
