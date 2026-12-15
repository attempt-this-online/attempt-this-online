#!/usr/bin/env python3
import json
from pathlib import Path
import runpy
import subprocess
import sys
import tempfile
import unittest

GATE = runpy.run_path(str(Path(__file__).with_name('check-browser-release.py')))


class ReleaseTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.export = Path(temp.name)
        self.put('index.html', '<!doctype html>')
        self.put('wasm/python.js', '/* local worker */')
        self.put('wasm/assets/LICENSE', 'Example notice')
        self.registry = {'python': {'worker': 'python'}}
        self.fixture_ids = {'python'}
        entry = {'source': ['https://example.org/source/v1.tar.gz'], 'notices': ['wasm/assets/LICENSE']}
        self.review = {'app': dict(entry), 'languages': {'python': dict(entry)}}
        index = GATE['render_index'](self.review, GATE['inventory'](self.export))
        self.put('licenses/index.html', index)
        self.review['files'] = GATE['inventory'](self.export)

    def put(self, name, contents):
        dest = self.export / name
        dest.parent.mkdir(parents=True, exist_ok=True)
        dest.write_text(contents)

    def verify(self):
        return GATE['verify'](self.export, self.registry, self.fixture_ids, self.review)

    def test_private_asset_denied_even_with_matching_inventory(self):
        self.put('wasm/assets/unkernel-gcc/example.img', 'private')
        self.review['files'] = GATE['inventory'](self.export)
        with self.assertRaisesRegex(ValueError, 'private runtime files.*example.img'):
            self.verify()

    def test_held_id_denied_even_if_in_fixture_coverage(self):
        self.registry['husk'] = self.registry['python']
        self.fixture_ids.add('husk')
        with self.assertRaisesRegex(ValueError, 'held IDs.*husk'):
            self.verify()

    def test_dyalog_requires_public_release_review(self):
        path = 'wasm/assets/dyalog-private/runtime/dyalog'
        self.put(path, 'private')
        self.review['files'] = GATE['inventory'](self.export)
        with self.assertRaisesRegex(ValueError, 'private runtime files.*dyalog-private'):
            self.verify()
        (self.export / path).unlink()
        self.review['files'] = GATE['inventory'](self.export)
        self.registry['dyalog_apl'] = self.registry['python']
        self.fixture_ids.add('dyalog_apl')
        with self.assertRaisesRegex(ValueError, 'held IDs.*dyalog_apl'):
            self.verify()

    def test_chapel_payload_is_denied_independently_of_registry(self):
        for path in ('wasm/assets/chapel-private/compiler/package.js',
                     'wasm/assets/chapel-private/compiler/emit-gate.data',
                     'wasm/assets/chapel-private'):
            with self.subTest(path=path):
                self.put(path, 'private')
                self.review['files'] = GATE['inventory'](self.export)
                with self.assertRaisesRegex(ValueError, 'private runtime files.*chapel-private'):
                    self.verify()
                (self.export / path).unlink()
                if (self.export / path).parent.name == 'compiler':
                    (self.export / path).parent.rmdir()
                    (self.export / path).parent.parent.rmdir()

    def test_chapel_registry_id_is_held_even_if_fixture_verified(self):
        self.registry['chapel'] = {'worker': 'chapel-private'}
        self.fixture_ids.add('chapel')
        self.review['languages']['chapel'] = self.review['languages']['python']
        self.put('wasm/chapel-private.js', '/* inert bootstrap */')
        self.review['files'] = GATE['inventory'](self.export)
        with self.assertRaisesRegex(ValueError, 'held IDs.*chapel'):
            self.verify()

    def test_unregistered_chapel_bootstrap_is_not_a_payload(self):
        self.put('wasm/chapel-private.js', '/* inert bootstrap */')
        self.review['files'] = GATE['inventory'](self.export)
        self.assertEqual(self.verify(), (1, 5))

    def test_cli_uses_the_shared_smoke_oracle(self):
        review = self.export.parent / f'{self.export.name}-review.json'
        registry = review.with_name(f'{self.export.name}-registry.json')
        for path, data in ((review, self.review), (registry, self.registry)):
            self.addCleanup(path.unlink, missing_ok=True)
            path.write_text(json.dumps(data))
        result = subprocess.run([
            sys.executable, Path(__file__).with_name('check-browser-release.py'),
            'verify', self.export, '--review', review, '--registry', registry,
        ], capture_output=True, text=True, check=True)
        self.assertIn('Verified exact inventory: 1 reviewed runtime IDs', result.stdout)

    def test_exact_release(self):
        self.assertEqual(self.verify(), (1, 4))
        self.assertIn('href="../wasm/assets/LICENSE"', (self.export / 'licenses/index.html').read_text())

    def test_extra_unregistered_payload(self):
        self.put('wasm/assets/unregistered/private.wasm', 'must not be deployed')
        with self.assertRaisesRegex(ValueError, 'unexpected=.*private.wasm'):
            self.verify()

    def test_replaced_and_missing_paths(self):
        self.put('wasm/python.js', 'different bytes')
        (self.export / 'index.html').unlink()
        with self.assertRaisesRegex(ValueError, 'missing=.*index.html.*changed=.*python.js'):
            self.verify()

    def test_symlink_not_followed(self):
        (self.export / 'alias').symlink_to(self.export / 'wasm', target_is_directory=True)
        with self.assertRaisesRegex(ValueError, 'symlink.*alias'):
            self.verify()

    def test_languages_match_registry_and_verified_catalog(self):
        self.registry['not-verified'] = self.registry['python']
        with self.assertRaisesRegex(ValueError, 'exactly match'):
            self.verify()
        self.review['languages']['not-verified'] = self.review['languages']['python']
        with self.assertRaisesRegex(ValueError, 'not in the verified catalog'):
            self.verify()

    def test_index_cannot_point_to_invented_local_notice(self):
        self.review['app']['notices'] = ['unreviewed.txt']
        with self.assertRaisesRegex(ValueError, 'nor an inventoried asset'):
            self.verify()
        self.review['app']['notices'] = ['javascript:alert(1)']
        with self.assertRaises(ValueError):
            self.verify()

    def test_index_hash_alone_is_not_enough(self):
        self.put('licenses/index.html', 'unrelated licenses')
        self.review['files'] = GATE['inventory'](self.export)
        with self.assertRaisesRegex(ValueError, 'licenses/index.html'):
            self.verify()

    def test_duplicate_manifest_keys_rejected(self):
        self.put('duplicate.json', '{"files": {}, "files": {}}')
        with self.assertRaisesRegex(ValueError, 'duplicate JSON key'):
            GATE['load'](self.export / 'duplicate.json')


if __name__ == '__main__':
    unittest.main()
