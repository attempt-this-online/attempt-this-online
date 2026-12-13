"""Lightweight Dyalog stage negative cases: no real packages or guest needed."""
import hashlib
import io
from pathlib import Path
import runpy
import tarfile
import tempfile
import unittest
from unittest.mock import patch

STAGE = Path(__file__).resolve().parents[2] / 'scripts/stage-dyalog-private.py'


class Stage(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.stage = runpy.run_path(str(STAGE))['stage']
        self.globals = self.stage.__globals__
        self.globals['ROOT'] = self.root
        self.env = {'ATO_WASM_EXPERIMENTAL':'1', 'ATO_DYALOG_LOCAL_USE':'1',
                    'ATO_WASM_PORTS':'dyalog-private', 'ATO_PRIVATE_BUILD_ROOT':str(self.root)}

    def test_explicit_private_flags_and_exact_marker_before_any_outputs(self):
        for name in self.env:
            with patch.dict('os.environ', {**self.env,name:''}, clear=True):
                with self.assertRaisesRegex(ValueError,'marked private build'):
                    self.stage(self.root/'new')
        with patch.dict('os.environ', self.env, clear=True):
            with self.assertRaisesRegex(ValueError,'marked private build'):
                self.stage(self.root/'new')
            (self.root/'.ato-private-build').write_bytes(self.globals['MARKER'])
            with self.assertRaisesRegex(ValueError,'ATO_DYALOG_INPUTS'):
                self.stage(self.root/'new')
        self.assertFalse((self.root/'new').exists())

    def test_rejects_input_symlinks_and_wrong_digest(self):
        source=self.root/'source'; source.write_bytes(b'abc')
        link=self.root/'link'; link.symlink_to(source)
        with self.assertRaises(OSError): self.globals['plain'](link)
        with self.assertRaisesRegex(ValueError,'SHA-256 mismatch'):
            self.globals['verified_copy'](source,self.root/'wrong',{'size':3,'sha256':'0'*64})

    def make_archive(self, *, wrong_alias=False):
        path=self.root/'test.tar'
        with tarfile.open(path,'w') as archive:
            item=tarfile.TarInfo('package/file'); item.size=3
            archive.addfile(item,io.BytesIO(b'abc'))
            alias=tarfile.TarInfo('package/alias'); alias.type=tarfile.LNKTYPE
            alias.linkname='untrusted' if wrong_alias else 'package/file'
            archive.addfile(alias)
        return path

    def test_only_exact_package_alias_and_regular_file_are_allowed(self):
        pin={'size':3,'sha256':hashlib.sha256(b'abc').hexdigest()}
        p=self.make_archive()
        with tarfile.open(p) as archive:
            self.globals['checked_tar'](archive,'package/',{'file':pin,'alias':pin},{'alias':'file'},self.root/'out')
        self.assertEqual((self.root/'out/alias').read_bytes(),b'abc')
        self.assertFalse((self.root/'out/alias').is_symlink())
        p=self.make_archive(wrong_alias=True)
        with tarfile.open(p) as archive, self.assertRaisesRegex(ValueError,'Wrong Dyalog archive alias'):
            self.globals['checked_tar'](archive,'package/',{'file':pin,'alias':pin},{'alias':'file'},self.root/'bad')


if __name__ == '__main__':
    unittest.main()
