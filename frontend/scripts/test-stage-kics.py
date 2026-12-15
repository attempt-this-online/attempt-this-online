"""Offline KiCS2 handoff checks. See wasm/kics/README.md for the real-input gate."""
import os
from pathlib import Path
import runpy
import shutil
import subprocess
import tempfile
import unittest
from unittest.mock import patch


FRONT = Path(__file__).resolve().parents[1]
KIT = runpy.run_path(str(FRONT / 'wasm/kics/bootstrap.py'))
STAGE = runpy.run_path(str(FRONT / 'scripts/stage-kics.py'))
VAR = 'ATO_KICS_BOOTSTRAP'


class Selection(unittest.TestCase):
    def test_default_native(self):
        with patch.dict(os.environ, {}, clear=True), patch('subprocess.run') as cmd:
            self.assertIsNone(KIT['select'](FRONT))
            k = Path('/scratch/kc')
            KIT['native'](k, [k / 'pkg/src'])
            cmd.assert_called_once_with([k / 'bin/.local/kics2c', '-v0',
                                         '-i/scratch/kc/lib:/scratch/kc/pkg/src', 'KiCS2.Compile'],
                                        cwd=k / 'src', env={'HOME': '/scratch', 'KICS2HOME': str(k)},
                                        check=True)

    def test_requires_opt_in_and_external_regular_path(self):
        with tempfile.TemporaryDirectory() as td, patch.dict(os.environ, {}, clear=True):
            file = Path(td).resolve() / 'input'
            file.touch()
            os.environ[VAR] = str(file)
            with self.assertRaises(ValueError):
                KIT['select'](FRONT)
            os.environ['ATO_WASM_EXPERIMENTAL'] = '1'
            link = file.with_name('link')
            link.symlink_to(file)
            for invalid in ('', 'relative', str(link), str(FRONT / 'README.md')):
                os.environ[VAR] = invalid
                with self.assertRaises(ValueError):
                    KIT['select'](FRONT)

    def test_unpinned_manifest_rejected_before_parsing(self):
        with self.assertRaisesRegex(ValueError, 'wrong generated manifest'):
            KIT['manifest'](bytes(KIT['MANIFEST_BYTES']))


@unittest.skipUnless(os.environ.get(VAR), 'needs verified external bootstrap and archive')
class RealHandoff(unittest.TestCase):
    def test_real_handoff(self):
        bundle = KIT['select'](FRONT)
        arc = Path(os.environ['ATO_KICS_CACHE']) / STAGE['archive']
        pin = STAGE['PINS'][STAGE['archive']][1]
        self.assertEqual(KIT['digest'](arc), pin)
        with tempfile.TemporaryDirectory() as td:
            root = Path(td).resolve()
            k = root / 'kc'
            k.mkdir()
            subprocess.run(['tar', '-xf', arc, '-C', k, '--strip-components=1',
                            '--no-same-owner'], check=True)
            shutil.copytree(k / 'lib-trunk/src', k / 'lib', dirs_exist_ok=True)
            bad = root / 'bad'
            data = bundle.read_bytes()
            start = len(KIT['receipt']())
            end = start + KIT['MANIFEST_BYTES']
            entries = KIT['manifest'](data[start:end])
            targets = [k / n for n in entries if not n.startswith('.cpm/')]
            self.assertEqual(len(targets), 246)
            with self.assertRaises(FileNotFoundError):
                KIT['install'](k, bad, pin)
            for pos in (0, start, end, len(data) - 1):
                bad.write_bytes(data[:pos] + bytes([data[pos] ^ 1]) + data[pos + 1:])
                with self.assertRaises(ValueError):
                    KIT['install'](k, bad, pin)
            for contents in (data[1:], data[:-1], data + b'x'):
                bad.write_bytes(contents)
                with self.assertRaises(ValueError):
                    KIT['install'](k, bad, pin)
            bad.write_bytes(data)
            bad.with_name('other').hardlink_to(bad)
            with self.assertRaises(ValueError):
                KIT['install'](k, bad, pin)
            with self.assertRaises(ValueError):
                KIT['install'](k, bundle, '0' * 64)
            self.assertFalse(any(f.exists() for f in targets))
            targets[-1].parent.mkdir(parents=True, exist_ok=True)
            targets[-1].symlink_to(bad)
            with self.assertRaises(ValueError):
                KIT['install'](k, bundle, pin)
            targets[-1].unlink()
            targets[-1].write_bytes(b'keep')
            with self.assertRaises(ValueError):
                KIT['install'](k, bundle, pin)
            self.assertEqual(targets[-1].read_bytes(), b'keep')
            targets[-1].unlink()
            dep = next(k / n for n in entries if n.startswith('.cpm/'))
            original = dep.read_bytes()
            dep.write_bytes(bytes(len(original)))
            with self.assertRaises(ValueError):
                KIT['install'](k, bundle, pin)
            dep.write_bytes(original)
            self.assertFalse(any(f.exists() for f in targets))
            KIT['install'](k, bundle, pin)
            KIT['verify'](k, entries)
            rebuilt = root / 'roundtrip'
            KIT['export'](k, data[start:end], rebuilt)
            self.assertEqual(KIT['digest'](rebuilt), KIT['digest'](bundle))


if __name__ == '__main__':
    unittest.main()
