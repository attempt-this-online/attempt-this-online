"""Exercise the shared WASI archive path without network or compiler access."""
import hashlib
import os
from pathlib import Path
import runpy
import tarfile
import tempfile
import unittest
from unittest.mock import patch


SCRIPTS = Path(__file__).parent
unpack = runpy.run_path(str(SCRIPTS / 'stage-math.py'))['unpack_libc']
WASI = runpy.run_path(str(SCRIPTS / 'stage-wasi.py'))
CACHE = 'ATO_WASI_SOURCE_CACHE'


class MathCacheTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.shared = self.root / 'shared'
        self.shared.mkdir()
        url, _, dirname = WASI['SOURCES']['wasi-libc']
        self.archive = self.root / (dirname + '.tar.gz')
        with tarfile.open(self.archive, 'w:gz') as tar:
            tar.addfile(tarfile.TarInfo(dirname + '/LICENSE'))
        digest = hashlib.sha256(self.archive.read_bytes()).hexdigest()
        self.enterContext(patch.dict(WASI['SOURCES'], {'wasi-libc': (url, digest, dirname)}))
        self.enterContext(patch.dict(os.environ, {CACHE: str(self.shared)}))
        self.fetch = self.enterContext(patch('subprocess.run', side_effect=AssertionError('network')))

    def test_explicit_shared(self):
        archive = self.archive.rename(self.shared / self.archive.name)
        folder, actual = unpack(WASI, self.root, self.root / 'out')
        self.assertEqual(actual, archive)
        self.assertTrue((folder / 'LICENSE').is_file())

    def test_standalone(self):
        del os.environ[CACHE]
        _, actual = unpack(WASI, self.root, self.root / 'out')
        self.assertEqual(actual, self.archive)

    def test_missing_and_corrupt_do_not_fall_back(self):
        archive = self.shared / self.archive.name
        for state in ('missing', 'corrupt'):
            if state == 'corrupt':
                archive.write_bytes(b'wrong')
            with self.subTest(state=state), self.assertRaisesRegex(ValueError, 'pinned WASI archive'):
                unpack(WASI, self.root, self.root / 'out')
        self.fetch.assert_not_called()
        self.assertFalse((self.root / 'out').exists())


if __name__ == '__main__':
    unittest.main()
