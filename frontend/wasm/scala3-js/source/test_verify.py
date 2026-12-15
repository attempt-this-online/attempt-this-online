"""Tiny offline checks for the canonical comparator and verified ZIP normalization."""
from pathlib import Path
import struct
import tempfile
import unittest
import zipfile

from verify import compare_members, zip_members


class TestMemberParity(unittest.TestCase):
    def test_compare_reports_sorted_first_difference(self):
        with self.assertRaisesRegex(ValueError, 'first difference at z/data'):
            compare_members({'a/data': 1, 'z/data': 2}, {'a/data': 1, 'z/data': 3}, 'test')
        self.assertEqual(compare_members({'foo': 1}, {'foo': 1}, 'test')['members'], 1)

    def test_zero_crc_wrapper_matches_normal_zip(self):
        with tempfile.TemporaryDirectory() as tmp:
            original = Path(tmp) / 'regular.zip'
            normalized = Path(tmp) / 'zero-crc.zip'
            with zipfile.ZipFile(original, 'w') as archive:
                archive.writestr('ir/item.sjsir', b'\x00real payload\xff')
            raw = bytearray(original.read_bytes())
            central = raw.index(b'PK\x01\x02')
            struct.pack_into('<I', raw, 14, 0)
            struct.pack_into('<I', raw, central + 16, 0)
            normalized.write_bytes(raw)
            self.assertEqual(zip_members(original), zip_members(normalized, True))
            raw[30] ^= 1  # local member name differs from the central directory
            normalized.write_bytes(raw)
            with self.assertRaisesRegex(ValueError, 'Bad local ZIP metadata'):
                zip_members(normalized, True)

    def test_traversal_name_is_rejected(self):
        with tempfile.TemporaryDirectory() as tmp:
            bad = Path(tmp) / 'bad.zip'
            with zipfile.ZipFile(bad, 'w') as archive:
                archive.writestr('../outside', b'bad')
            with self.assertRaisesRegex(ValueError, 'Invalid ZIP name'):
                zip_members(bad)


if __name__ == '__main__':
    unittest.main()
