"""Exercise the offline stage contract with synthetic, deliberately small inputs."""
import hashlib
import io
import json
from pathlib import Path
import runpy
import tarfile
import tempfile
import unittest
from unittest.mock import patch
import zipfile

PORT = Path(__file__).resolve().parent
STAGER = PORT.parents[1] / 'scripts/stage-unkernel.py'


def pin(data):
    return len(data), hashlib.sha256(data).hexdigest()


class Stage(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.inputs = self.root / 'inputs'
        self.output = self.root / 'output'
        self.inputs.mkdir()
        self.output.mkdir()
        self.stage = runpy.run_path(str(STAGER))['stage']
        self.env = {'ATO_WASM_EXPERIMENTAL': '1', 'ATO_UNKERNEL_LOCAL_REVIEW': '1',
                    'ATO_UNKERNEL_INPUTS': str(self.inputs), 'ATO_UNKERNEL_LANGUAGES': 'deno'}

    def test_requires_two_explicit_guards(self):
        for name in ('ATO_WASM_EXPERIMENTAL', 'ATO_UNKERNEL_LOCAL_REVIEW'):
            with patch.dict('os.environ', {**self.env, name: '0'}, clear=True):
                with self.assertRaisesRegex(ValueError, 'is private'):
                    self.stage(self.output)
        self.assertEqual(list(self.output.iterdir()), [])

    def test_rejects_bad_selection_before_staging(self):
        for names in ('', 'deno,deno', 'deno,other'):
            with patch.dict('os.environ', {**self.env, 'ATO_UNKERNEL_LANGUAGES': names}, clear=True):
                with self.assertRaisesRegex(ValueError, 'unique comma-separated'):
                    self.stage(self.output)
        self.assertEqual(list(self.output.iterdir()), [])

    def test_refuses_missing_and_symlinked_inputs(self):
        with patch.dict('os.environ', self.env, clear=True):
            with self.assertRaisesRegex(ValueError, 'Missing regular'):
                self.stage(self.output)
            (self.root / 'linked').touch()
            (self.inputs / 'unkernel.tgz').symlink_to(self.root / 'linked')
            (self.inputs / 'debian.erofs').symlink_to(self.root / 'linked')
            with self.assertRaisesRegex(ValueError, 'Missing regular'):
                self.stage(self.output)
        self.assertEqual(list(self.output.iterdir()), [])

    def tiny_inputs(self):
        g = self.stage.__globals__
        wasm, deno = b'\0asm', b'fake-ELF'
        with tarfile.open(self.inputs / 'unkernel.tgz', 'w:gz') as archive:
            for name in g['SDK_FILES']:
                data = wasm if name.endswith('.wasm') else b'seed\n'
                member = tarfile.TarInfo('package/' + name)
                member.size = len(data)
                archive.addfile(member, io.BytesIO(data))
        (self.inputs / 'debian.erofs').write_bytes(b'fake erofs')
        with zipfile.ZipFile(self.inputs / 'deno-aarch64-unknown-linux-gnu.zip', 'w') as archive:
            archive.writestr('deno', deno)
        records = {p.name: dict(zip(('size', 'sha256'), pin(p.read_bytes()))) for p in self.inputs.iterdir()}
        replacement = {'plan': lambda names: {k: v for k, v in records.items() if names or k == 'debian.erofs'},
                       'KERNEL': pin(wasm), 'ELFS': {'deno': pin(deno)}}
        return g, replacement, deno

    def test_real_archive_outputs_are_relative_regular_files_and_registry_is_selected(self):
        g, replacement, deno = self.tiny_inputs()
        with patch.dict(g, replacement), patch.dict('os.environ', self.env, clear=True):
            result = self.stage(self.output)
        self.assertEqual(result, {'deno': {'worker': 'unkernel', 'options': True, 'requiresIsolation': True}})
        self.assertEqual(json.loads((self.output / 'enabled.json').read_text()), ['deno'])
        self.assertEqual((self.output / 'deno-aarch64').read_bytes(), deno)
        self.assertFalse(any(p.is_symlink() for p in self.output.rglob('*')))
        self.assertFalse((self.output / 'node-aarch64').exists())

    def test_wrong_derived_digest_leaves_no_partial_outputs(self):
        g, replacement, deno = self.tiny_inputs()
        replacement['ELFS']['deno'] = pin(b'X' * len(deno))
        with patch.dict(g, replacement), patch.dict('os.environ', self.env, clear=True):
            with self.assertRaisesRegex(ValueError, 'Incorrect SHA-256: deno-aarch64'):
                self.stage(self.output)
        self.assertEqual(list(self.output.iterdir()), [])


if __name__ == '__main__':
    unittest.main()
