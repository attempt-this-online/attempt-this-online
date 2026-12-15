"""Synthetic private staging guards and source transformations (no build/download)."""

import hashlib
import importlib.util
import io
import os
from pathlib import Path
import runpy
import struct
import tarfile
import tempfile
import unittest
from unittest.mock import patch

HERE = Path(__file__).resolve().parent
KIT = runpy.run_path(str(HERE.parent / 'wasm/held-golf-private/private_stage.py'))


def load(name):
    spec = importlib.util.spec_from_file_location(name, HERE / f'stage-{name}.py')
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


class StaticPrivateStages(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.temp = Path(temp.name).resolve()
        self.front = self.temp / 'checkout/frontend'
        self.assets = self.front / 'public/wasm/assets/staging-job'
        self.assets.mkdir(parents=True)
        self.marker = self.front.parent / '.ato-private-build'
        self.marker.write_bytes(KIT['MARKER'])
        self.dest = self.assets / 'j-uby-private'
        self.dest.mkdir()
        self.settings = {'ATO_WASM_EXPERIMENTAL': '1', 'ATO_PRIVATE_J_UBY': '1',
                         'ATO_PRIVATE_BUILD_ROOT': str(self.front.parent)}

    def test_denies_missing_opt_in_wrong_root_and_bad_marker(self):
        for setting in self.settings:
            with self.subTest(setting=setting), patch.dict(os.environ,
                    {k: v for k, v in self.settings.items() if k != setting}, clear=True):
                with self.assertRaisesRegex(ValueError, 'is for private builds only'):
                    KIT['require_private'](self.front, self.dest, 'j-uby-private', 'ATO_PRIVATE_J_UBY')
        with patch.dict(os.environ, self.settings, clear=True):
            self.marker.write_bytes(b'wrong')
            with self.assertRaisesRegex(ValueError, 'exact .ato-private-build'):
                KIT['require_private'](self.front, self.dest, 'j-uby-private', 'ATO_PRIVATE_J_UBY')
            other = self.temp / 'copied-marker'; other.write_bytes(KIT['MARKER'])
            self.marker.unlink(); self.marker.symlink_to(other)
            with self.assertRaisesRegex(ValueError, 'exact .ato-private-build'):
                KIT['require_private'](self.front, self.dest, 'j-uby-private', 'ATO_PRIVATE_J_UBY')
        self.assertEqual(list(self.dest.iterdir()), [])

    def test_denies_output_and_inputs_in_wrong_locations(self):
        own = self.front / 'func.rb'; own.write_text('fixture')
        other = self.temp / 'j-uby-private'; other.mkdir()
        with patch.dict(os.environ, self.settings | {'ATO_J_UBY_FUNC': str(own)}, clear=True):
            with self.assertRaisesRegex(ValueError, 'empty, nonsymlink scheduler profile directory'):
                KIT['require_private'](self.front, other, 'j-uby-private', 'ATO_PRIVATE_J_UBY')
            with self.assertRaisesRegex(ValueError, 'external input'):
                KIT['private_input'](self.front, 'ATO_J_UBY_FUNC')
        self.assertEqual(list(other.iterdir()), [])

    def test_husk_stops_before_toolchain_or_sibling_on_wrong_source_digest(self):
        module = load('husk-private')
        archive = self.temp / 'not-husk.tgz'; archive.write_bytes(b'not the pinned archive')
        dest = self.assets / 'husk-private'; dest.mkdir()
        env = self.settings | {'ATO_PRIVATE_HUSK': '1', 'ATO_HUSK_ARCHIVE': str(archive)}
        with patch.object(module, 'FRONT', self.front), patch.object(module, 'SUPPORT', HERE.parent / 'wasm/held-golf-private'), \
                patch.dict(os.environ, env, clear=True), patch.object(module.subprocess, 'check_output') as compiler:
            with self.assertRaisesRegex(ValueError, 'Unexpected SHA-256'):
                module.stage(dest)
            compiler.assert_not_called()
        self.assertEqual(list(dest.iterdir()), [])

    def test_juby_overlay_separate_from_ruby(self):
        module = load('j-uby-private')
        frag = b'x' * 6304
        func = self.temp / 'func.rb'; func.write_bytes(frag)
        ruby = self.assets / 'ruby'; ruby.mkdir()
        fake_wasm = b'y' * 32
        (ruby / 'ruby.wasm').write_bytes(fake_wasm)
        original = b'unchanged Ruby pack'
        (ruby / 'ruby-files.bin.gz').write_bytes(original)
        with (ruby / 'ruby.wasm').open('rb') as f:
            wasmd = hashlib.file_digest(f, 'sha256').hexdigest()
        env = self.settings | {'ATO_J_UBY_FUNC': str(func)}
        with patch.object(module, 'FRONT', self.front), patch.object(module, 'SUPPORT', HERE.parent / 'wasm/held-golf-private'), \
                patch.dict(os.environ, env, clear=True), patch.object(module, 'RUBY_SHA', wasmd), patch.object(module, 'RUBY_BYTES', len(fake_wasm)):
            with self.assertRaisesRegex(ValueError, 'Unexpected pinned J-uby'):
                module.stage(self.dest)
            self.assertEqual(list(self.dest.iterdir()), [])
            with patch.object(module, 'SOURCE_SHA', hashlib.sha256(frag).hexdigest()):
                self.assertEqual(module.stage(self.dest), {'j_uby': {'worker': 'j-uby-private', 'options': True}})
        data = (self.dest / 'preloads.bin').read_bytes()
        records = {}
        while data:
            p, s = struct.unpack('<II', data[:8]); records[data[8:8+p]] = data[8+p:8+p+s]; data = data[8+p+s:]
        self.assertEqual(records[b'/opt/J-uby/func.rb'], frag)
        self.assertTrue(records[b'/opt/J-uby/fixnum.rb'].startswith(b'Fixnum = Integer'))
        self.assertEqual((ruby / 'ruby-files.bin.gz').read_bytes(), original)
        self.assertEqual(sorted(x.name for x in self.dest.iterdir()), ['preloads.bin', 'private-receipt.json'])

    def test_failed_build_does_not_replace_empty_leaf(self):
        with self.assertRaisesRegex(RuntimeError, 'compile failed'):
            with KIT['pending_leaf'](self.dest) as leaf:
                (leaf / 'partial').touch()
                raise RuntimeError('compile failed')
        self.assertEqual(list(self.dest.iterdir()), [])
        self.assertEqual(list(self.assets.iterdir()), [self.dest])

    def test_husk_extracts_only_expected_members_and_checks_port_anchor(self):
        module = load('husk-private')
        archive = self.temp / 'members.tgz'; target = self.temp / 'extract'; target.mkdir()
        rev = f'Husk-{module.REVISION}/'
        with tarfile.open(archive, 'w:gz') as tar:
            names = [name + '.hs' for name in sorted(module.SOURCES)] + ['revdictionary.tsv', 'unrelated.wasm']
            for name in names:
                data = name.encode('utf-8'); item = tarfile.TarInfo(rev + name); item.size = len(data)
                tar.addfile(item, io.BytesIO(data))
        with patch.object(module, 'DICTIONARY_BYTES', len(b'revdictionary.tsv')):
            module.unpack(archive, target)
        self.assertFalse((target / 'unrelated.wasm').exists())
        self.assertEqual(len(list(target.iterdir())), len(module.SOURCES) + 1)
        with self.assertRaisesRegex(ValueError, 'unique Husk port anchor'):
            module.runtime_host('wrong worker', 'private files')
        host = (HERE.parent / 'public/wasm/ghchost.js').read_text(encoding='utf-8')
        staged = module.runtime_host(host, '    private files\n')
        self.assertIn('data.huskOutputState', staged)
        self.assertIn("new URL('./assets/ghchost/', self.location.href).href", staged)


if __name__ == '__main__':
    unittest.main()
