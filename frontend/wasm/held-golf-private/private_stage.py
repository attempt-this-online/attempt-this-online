"""Guards and receipts shared by the two private source-only golf adapters."""

from contextlib import contextmanager
import hashlib
import json
import os
from pathlib import Path
import shutil
import stat
import tempfile

MARKER = b'ATO private build; do not deploy\n'


def require_private(frontend, destination, profile, opt_in):
    root = Path(frontend).resolve().parent
    raw_root = os.getenv('ATO_PRIVATE_BUILD_ROOT')
    if (os.getenv('ATO_WASM_EXPERIMENTAL') != '1' or os.getenv(opt_in) != '1'
            or not raw_root or Path(raw_root).resolve() != root):
        raise ValueError(f'{profile} is for private builds only; set ATO_WASM_EXPERIMENTAL=1, {opt_in}=1, and ATO_PRIVATE_BUILD_ROOT')
    marker = root / '.ato-private-build'
    if not marker.is_file() or marker.is_symlink() or marker.stat().st_size != len(MARKER) or marker.read_bytes() != MARKER:
        raise ValueError('Expected the exact .ato-private-build marker in the checkout root')
    raw = Path(destination)
    dest = raw.resolve()
    asset_root = Path(frontend).resolve() / 'public/wasm/assets'
    if (raw.absolute() != dest or dest.name != profile or dest.parent.parent != asset_root
            or not dest.is_dir() or any(dest.iterdir())):
        raise ValueError('Expected an empty, nonsymlink scheduler profile directory in the marked checkout')
    if shutil.disk_usage('/').free < 20 * 2**30 + 128 * 2**20:
        raise ValueError('Insufficient root disk reserve for a private build')
    return dest


def private_input(frontend, var, *, directory=False):
    value = os.getenv(var)
    if not value:
        raise ValueError(f'Supply a lawfully held, verified external input via {var}')
    root = Path(frontend).resolve().parent
    path = Path(value).resolve(strict=True)
    if path.is_relative_to(root) or not (path.is_dir() if directory else stat.S_ISREG(path.stat().st_mode)):
        raise ValueError(f'{var} must point to an existing external input of the expected type')
    return path


def verify(path, expect, maximum, *, size=None):
    with path.open('rb') as f:
        info = os.fstat(f.fileno())
        if not stat.S_ISREG(info.st_mode) or not 0 < info.st_size <= maximum or (size is not None and size != info.st_size):
            raise ValueError(f'Unexpected file size/type: {path.name}')
        if hashlib.file_digest(f, 'sha256').hexdigest() != expect:
            raise ValueError(f'Unexpected SHA-256: {path.name}')


@contextmanager
def pending_leaf(destination):
    with tempfile.TemporaryDirectory(dir=destination.parent) as temp:
        leaf = Path(temp) / 'leaf'
        leaf.mkdir(mode=0o700)
        yield leaf
        if destination.is_symlink() or not destination.is_dir() or any(destination.iterdir()):
            raise ValueError('Private staging destination changed')
        leaf.replace(destination)


def receipt(leaf, **identity):
    record = {}
    for path in sorted(leaf.iterdir()):
        with path.open('rb') as f:
            record[path.name] = {'sha256': hashlib.file_digest(f, 'sha256').hexdigest(), 'bytes': path.stat().st_size}
    (leaf / 'private-receipt.json').write_text(json.dumps({
        'notice': 'Private local runtime only. Do not deploy or redistribute.', **identity, 'files': record,
    }, indent=2) + '\n', encoding='utf-8')
