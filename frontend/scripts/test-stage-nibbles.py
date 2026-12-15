"""Exercise Nibbles archive acquisition without network or compiler access."""
import hashlib
import os
from pathlib import Path
import runpy
import shutil
import tarfile
import tempfile
import unittest
from unittest.mock import patch

STAGE = runpy.run_path(str(Path(__file__).with_name('stage-nibbles.py')))
CACHE = 'ATO_NIBBLES_SOURCE_CACHE'


class NibblesSourcesTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.work = self.root / 'work'
        self.work.mkdir()
        self.archive = self.root / 'core.tar.gz'
        with tarfile.open(self.archive, 'w:gz') as archive:
            archive.addfile(tarfile.TarInfo('source'))
        self.pin = dict(STAGE['PINS'][self.archive.name])
        self.pin['sha256'] = hashlib.sha256(self.archive.read_bytes()).hexdigest()
        self.enterContext(patch.dict(STAGE['PINS'], {self.archive.name: self.pin}))
        self.enterContext(patch.dict(os.environ, {CACHE: str(self.root)}))
        self.fetch = self.enterContext(patch.object(STAGE['sp'], 'run'))

    def acquire(self):
        with STAGE['download'](self.work, self.archive.name) as archive:
            self.assertEqual(archive.getnames(), ['source'])

    def test_reads_pinned_snapshot(self):
        self.acquire()
        self.fetch.assert_not_called()
        self.assertEqual(self.archive.read_bytes(), (self.work / self.archive.name).read_bytes())

    def test_invalid_cache_never_downloads(self):
        for directory in ('', str(self.root / 'absent'), str(STAGE['FRONT'])):
            with self.subTest(directory=directory), patch.dict(os.environ, {CACHE: directory}):
                with self.assertRaisesRegex(ValueError, CACHE):
                    self.acquire()
        self.fetch.assert_not_called()

    def test_missing_and_symlink_never_download(self):
        saved = self.archive.rename(self.root / 'other')
        with self.assertRaisesRegex(ValueError, 'regular'):
            self.acquire()
        self.archive.symlink_to(saved)
        with self.assertRaisesRegex(ValueError, 'regular'):
            self.acquire()
        self.fetch.assert_not_called()

    def test_incorrect_digest_never_downloads(self):
        self.archive.write_bytes(b'wrong')
        with self.assertRaisesRegex(ValueError, 'SHA-256'):
            self.acquire()
        self.fetch.assert_not_called()
        self.assertEqual(self.archive.read_bytes(), b'wrong')

    def test_unset_preserves_download_and_checksum(self):
        del os.environ[CACHE]

        def download(cmd, check):
            self.assertEqual(cmd[0], 'curl')
            self.assertEqual(cmd[-1], self.pin['url'])
            self.assertTrue(check)
            shutil.copyfile(self.archive, cmd[cmd.index('-o') + 1])

        self.fetch.side_effect = download
        self.acquire()
        self.fetch.assert_called_once()
        self.archive.write_bytes(b'wrong')
        with self.assertRaisesRegex(ValueError, 'SHA-256'):
            self.acquire()


if __name__ == '__main__':
    unittest.main()
