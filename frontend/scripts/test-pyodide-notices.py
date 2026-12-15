"""Focused integrity checks; all test cache data are local and synthetic."""

import hashlib
import importlib.util
import io
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
from zipfile import ZipFile

loader = importlib.util.spec_from_file_location('pyodide_notices', Path(__file__).with_name('pyodide-notices.py'))
notices = importlib.util.module_from_spec(loader)
loader.loader.exec_module(notices)


def spec(data):
    return {'bytes': len(data), 'sha256': hashlib.sha256(data).hexdigest()}


class StageNoticesTests(unittest.TestCase):
    raw = b'/* Exact notice. */\nint not_a_notice;\n'
    expected = b'/* Exact notice. */\n'
    url = 'https://raw.githubusercontent.com/o/p/8ee/NOTICE'
    asset = b'candidate bytes, not copied'

    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.cache = self.root / 'cache'
        self.leaf = self.cache / 'pyodide-notices-0.27.7'
        self.leaf.mkdir(parents=True)
        self.pack = self.root / 'assets'
        self.pack.mkdir()
        (self.pack / 'dummy.wasm').write_bytes(self.asset)
        self.dest = self.root / 'staged'
        self.cached = self.leaf / spec(self.raw)['sha256']
        self.manifest = self.root / 'inputs.json'
        self.data = {
            'runtime': '0.27.7', 'revision': 'synthetic',
            'raw_notices': {'example.txt': {**spec(self.raw), 'url': self.url, 'extract': 'first-c-comment',
                                            'notice_sha256': spec(self.expected)['sha256']}},
            'sources': {'example': {'url': self.url, 'revision': 'synthetic'}},
            'profiles': {'core': {'source': ['example'], 'notices': ['example.txt'], 'assets': ['dummy.wasm']}},
            'expected_assets': {'dummy.wasm': spec(self.asset)}, 'unresolved': ['Still unresolved'],
        }
        self.write_manifest()
        self.addCleanup(patch.stopall)
        patch.object(notices, 'MANIFEST', self.manifest).start()
        patch.object(notices.shutil, 'disk_usage', return_value=type('Disk', (), {'free': 32 * 2**30})()).start()
        self.opener = patch.object(notices, 'build_opener', side_effect=AssertionError('unexpected network')).start()

    def write_manifest(self):
        self.manifest.write_text(json.dumps(self.data))

    def test_exact_offline_index_and_receipt_without_copying_candidate(self):
        self.cached.write_bytes(self.raw)
        self.assertEqual(notices.stage(self.dest, self.cache, offline=True, assets=self.pack), 1)
        self.assertEqual((self.dest / 'notices/example.txt').read_bytes(), self.expected)
        index = json.loads((self.dest / 'index.json').read_text())
        self.assertEqual(index['profiles']['core'], {'source': [self.url], 'notices': ['notices/example.txt']})
        self.assertEqual(index['unresolved'], ['Still unresolved'])
        receipt = json.loads((self.dest / 'receipt.json').read_text())
        self.assertEqual(receipt['candidate_assets_verified'], {'dummy.wasm': spec(self.asset)})
        for path, want in receipt['files'].items():
            self.assertEqual(spec((self.dest / path).read_bytes()), want)
        self.assertFalse((self.dest / 'dummy.wasm').exists())
        self.assertFalse(self.opener.called)
        with self.assertRaisesRegex(ValueError, 'Destination must be new'):
            notices.stage(self.dest, self.cache, offline=True)

    def test_bad_cache_no_destination(self):
        self.cached.write_bytes(self.raw.replace(b'Exact', b'Wrong'))
        with self.assertRaisesRegex(ValueError, 'SHA-256 mismatch'):
            notices.stage(self.dest, self.cache, offline=True)
        self.assertFalse(self.dest.exists())
        self.assertFalse(self.opener.called)

    def test_missing_cache_is_not_fetched_offline(self):
        with self.assertRaises(FileNotFoundError):
            notices.stage(self.dest, self.cache, offline=True)
        self.assertFalse(self.dest.exists())
        self.assertFalse(self.opener.called)

    def test_mismatch_in_candidate_prevents_publication(self):
        self.cached.write_bytes(self.raw)
        (self.pack / 'dummy.wasm').write_bytes(b'wrong version')
        with self.assertRaisesRegex(ValueError, 'Candidate asset does not match'):
            notices.stage(self.dest, self.cache, offline=True, assets=self.pack)
        self.assertFalse(self.dest.exists())

    def test_low_disk_and_untrusted_url_fail_before_staging(self):
        notices.shutil.disk_usage.return_value.free = notices.DISK_FLOOR
        with self.assertRaisesRegex(ValueError, 'Insufficient free space'):
            notices.stage(self.dest, self.cache, offline=True)
        self.data['raw_notices']['example.txt']['url'] = self.url.replace('https:', 'http:')
        self.write_manifest()
        with self.assertRaisesRegex(ValueError, 'Expected a pinned official HTTPS notice URL'):
            notices.stage(self.dest, self.cache)
        self.assertFalse(self.dest.exists())
        self.assertFalse(self.opener.called)

    def test_selected_profile_excludes_unselected_assets(self):
        self.data['profiles']['optional'] = {'source': ['example'], 'notices': ['example.txt'], 'assets': ['absent.whl']}
        self.data['expected_assets']['absent.whl'] = spec(b'not present')
        self.write_manifest()
        self.cached.write_bytes(self.raw)
        notices.stage(self.dest, self.cache, offline=True, assets=self.pack, profiles=['core'])
        idx = json.loads((self.dest / 'index.json').read_text())
        self.assertEqual(list(idx['profiles']), ['core'])
        with self.assertRaisesRegex(ValueError, 'Unknown or empty profile'):
            notices.stage(self.root / 'unknown', self.cache, offline=True, profiles=['not-in-index'])

    def test_wheel_member_pins_are_independently_verified(self):
        stream = io.BytesIO()
        with ZipFile(stream, 'w') as archive:
            archive.writestr('module.so', b'side module bytes')
            archive.writestr('LICENSE.txt', b'notice')
        wheel = stream.getvalue()
        (self.pack / 'tested.whl').write_bytes(wheel)
        checked = {'tested.whl': {**spec(wheel), 'members': {'module.so': spec(b'side module bytes')}}}
        self.assertEqual(notices.verify_assets(self.pack, checked), checked)
        checked['tested.whl']['members']['module.so'] = spec(b'wrong in wheel')
        with self.assertRaisesRegex(ValueError, 'Size or SHA-256 mismatch: tested.whl:module.so'):
            notices.verify_assets(self.pack, checked)

    def test_archive_notice_is_extracted_and_digest_checked(self):
        stream = io.BytesIO()
        with ZipFile(stream, 'w') as archive:
            archive.writestr('Notice', self.expected)
            archive.writestr('other_source.c', b'not a notice')
        extract = {'extract': 'zip-member', 'member': 'Notice', 'notice_sha256': spec(self.expected)['sha256']}
        self.assertEqual(notices.exact_notice(stream.getvalue(), extract, 'test'), self.expected)
        extract['notice_sha256'] = '0' * 64
        with self.assertRaisesRegex(ValueError, 'Extracted notice SHA-256 mismatch'):
            notices.exact_notice(stream.getvalue(), extract, 'test')


if __name__ == '__main__':
    unittest.main()
