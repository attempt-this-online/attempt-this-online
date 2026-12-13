"""Exercise the Chapel stager with small synthetic pins; no external binaries."""

import base64
import hashlib
import json
import os
from pathlib import Path
import runpy
import tempfile
import unittest
from unittest.mock import patch

STAGER = Path(__file__).resolve().parents[2] / 'scripts/stage-chapel-private.py'


def pin(data):
    return {'size': len(data), 'sha256': hashlib.sha256(data).hexdigest()}


class StageChapelTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        folder = Path(temp.name).resolve()
        self.root = folder / 'checkout'
        self.profile = self.root / 'frontend/wasm/chapel-private'
        self.profile.mkdir(parents=True)
        self.cache = folder / 'inputs'
        (self.cache / 'compiler').mkdir(parents=True)
        self.dest = self.root / 'profile-stage'
        self.dest.mkdir()
        namespace = runpy.run_path(str(STAGER))
        self.stage = namespace['stage']
        self.stage.__globals__.update(ROOT=self.root, PROFILE=self.profile)
        self.marker = self.root / '.ato-private-build'
        self.marker.write_bytes(namespace['MARKER'])
        self.env = {'ATO_WASM_PORTS': 'chapel-private', 'ATO_WASM_EXPERIMENTAL': '1',
                    'ATO_CHAPEL_LOCAL_USE': '1', 'ATO_PRIVATE_BUILD_ROOT': str(self.root),
                    'ATO_CHAPEL_INPUTS': str(self.cache)}
        self.raw = bytes(range(256)) * 193 + b'tail'  # over one base64 chunk
        self.payload = {name: name.encode() for name in namespace['EXPECTED_INPUTS']}
        self.payload['compiler/emit-gate.data'] = self.raw
        self.payload['compiler/emit-gate.js'] = namespace['HOOK']
        chunks = [base64.b64encode(self.raw[i:i+49152]).decode('ascii')
                  for i in range(0, len(self.raw), 49152)]
        self.package = ("Object.defineProperty(self, 'chapelPackageChunks', {value: Object.freeze("
                        + json.dumps(chunks, separators=(',', ':')) + ")});\n").encode()
        self.host = self.root / 'frontend/public/wasm/wasi-host.js'
        self.host.parent.mkdir(parents=True)
        self.host.write_bytes(b'host data')
        self.sources = namespace['OWNER_SOURCES']
        for name in self.sources:
            (self.profile / name).write_bytes(name.encode())
        for name, body in self.payload.items():
            (self.cache / name).write_bytes(body)
        self.lock = {'profile': 'synthetic', 'release_ready': False,
                     'inputs': {name: pin(body) for name, body in self.payload.items()},
                     'generated_package': pin(self.package), 'wasi_host': pin(b'host data')}
        self.write_lock()

    def write_lock(self):
        (self.profile / 'assets.lock.json').write_text(json.dumps(self.lock))

    def reject(self, expected, *, env=None, exception=ValueError, dest=None):
        with patch.dict(os.environ, self.env if env is None else env, clear=True):
            with self.assertRaisesRegex(exception, expected):
                self.stage(self.dest if dest is None else dest)
        self.assertEqual(list(self.dest.iterdir()), [])
        self.assertEqual(list(self.root.glob('.chapel-private-*')), [])

    def test_exact_outputs_and_package_round_trip(self):
        (self.cache / 'unrelated.data').write_bytes(b'do not traverse or copy')
        with patch.dict(os.environ, self.env, clear=True):
            entry = self.stage(self.dest)
        self.assertEqual(entry, {'chapel': {'worker': 'chapel-private', 'options': False,
                                           'requiresIsolation': True}})
        expected = set(self.payload) - {'compiler/emit-gate.data'}
        expected.update(self.sources, ['compiler/package.js', 'PRIVATE-NO-REDISTRIBUTION.md'])
        self.assertEqual({p.relative_to(self.dest).as_posix() for p in self.dest.rglob('*')
                          if p.is_file()}, expected)
        for name in expected & self.payload.keys():
            self.assertEqual((self.dest / name).read_bytes(), self.payload[name])
        self.assertEqual((self.dest / 'compiler/package.js').read_bytes(), self.package)

    def test_guard_flags_and_marker(self):
        for key in ('ATO_WASM_PORTS', 'ATO_WASM_EXPERIMENTAL', 'ATO_CHAPEL_LOCAL_USE',
                    'ATO_PRIVATE_BUILD_ROOT'):
            with self.subTest(key=key):
                self.reject('requires explicit local use', env={k: v for k, v in self.env.items() if k != key})
        self.marker.unlink()
        foreign = self.cache / 'marker'
        foreign.write_bytes(b'ATO private build; do not deploy\n')
        self.marker.symlink_to(foreign)
        self.reject('regular private build marker')
        self.marker.unlink()
        self.marker.write_bytes(b'ATO private build; do not deploy')
        self.reject('regular private build marker')

    def test_unsafe_cache_paths_and_mode(self):
        for path in ('inputs', '/', str(self.root), str(self.cache) + '/../inputs',
                     str(self.cache) + '/.', str(self.cache.parent) + '//inputs'):
            with self.subTest(path=path):
                self.reject('absolute path|external and separate', env={**self.env, 'ATO_CHAPEL_INPUTS': path})
        previous = self.cache.stat().st_mode
        self.cache.chmod(previous | 0o020)
        self.reject('must not be group- or world-writable')

    def test_symlink_cache_component_and_nested_directory(self):
        alias = self.cache.parent / 'alias'
        alias.symlink_to(self.cache.parent, target_is_directory=True)
        self.reject('Not a directory|symlink', exception=OSError,
                    env={**self.env, 'ATO_CHAPEL_INPUTS': str(alias / 'inputs')})
        compiler = self.cache / 'compiler'
        real = self.cache / 'real'
        compiler.rename(real)
        compiler.symlink_to(real, target_is_directory=True)
        self.reject('Not a directory|symlink', exception=OSError)

    def test_leaf_symlink_and_fifo(self):
        asset = self.cache / 'args.json'
        asset.rename(self.cache / 'actual')
        asset.symlink_to('actual')
        self.reject('Not a regular Chapel input')
        asset.unlink()
        os.mkfifo(asset)
        self.reject('Not a regular Chapel input')

    def test_nonempty_and_symlink_stage_destinations_preserved(self):
        sentinel = self.dest / 'keep'
        sentinel.write_bytes(b'keep')
        with patch.dict(os.environ, self.env, clear=True), self.assertRaisesRegex(ValueError, 'empty private'):
            self.stage(self.dest)
        self.assertEqual(sentinel.read_bytes(), b'keep')
        sentinel.unlink()
        alias = self.dest.with_name('dest-link')
        alias.symlink_to(self.dest, target_is_directory=True)
        self.reject('Not a directory|symlink', exception=OSError, dest=alias)
        self.assertTrue(alias.is_symlink())

    def test_wrong_bytes_and_wrong_length_leave_no_assets(self):
        path = self.cache / 'compiler/emit-gate.data'
        path.write_bytes(b'!' + self.raw[1:])
        self.reject('size/SHA-256 mismatch.*emit-gate.data')
        path.write_bytes(self.raw[:-1])
        self.reject('size mismatch.*emit-gate.data')
        path.unlink()
        self.reject('emit-gate.data', exception=FileNotFoundError)

    def test_generated_pin_and_stock_hook_must_match(self):
        generated = self.lock['generated_package'].copy()
        self.lock['generated_package']['sha256'] = '0' * 64
        self.write_lock()
        self.reject('Generated Chapel package size/SHA-256 mismatch')
        self.lock['generated_package'] = generated
        name = 'compiler/emit-gate.js'
        for data in (b'missing hook', self.payload[name] * 2):
            with self.subTest(data=data):
                (self.cache / name).write_bytes(data)
                self.lock['inputs'][name] = pin(data)
                self.write_lock()
                self.reject('Wrong stock Chapel compiler package hook')

    def test_lock_rejects_unknown_paths_and_duplicate_keys(self):
        name = 'args.json'
        self.lock['inputs']['../args.json'] = self.lock['inputs'].pop(name)
        self.write_lock()
        self.reject('Invalid private Chapel lock')
        (self.profile / 'assets.lock.json').write_text('{"inputs":{},"inputs":{}}')
        self.reject('Duplicate Chapel lock key')

    def test_wasi_host_drift_and_missing_owner_source(self):
        self.host.write_bytes(b'host fail')
        self.reject('size/SHA-256 mismatch.*wasi-host.js')
        self.host.write_bytes(b'host data')
        (self.profile / self.sources[0]).unlink()
        self.reject(self.sources[0], exception=FileNotFoundError)


if __name__ == '__main__':
    unittest.main()
