"""Exercise the shared loopback preview server with a real HTTP connection."""

from functools import partial
from http.client import HTTPConnection
from http.server import ThreadingHTTPServer
from pathlib import Path
import runpy
import tempfile
from threading import Thread
import unittest

HANDLER = runpy.run_path(str(Path(__file__).with_name('serve-browser-preview.py')))['Handler']


class PreviewTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        root = Path(temp.name)
        self.body = bytes(range(20))
        self.disk = '/wasm/assets/unkernel/debian.erofs'
        self.gnu = '/wasm/assets/unkernel-gcc/root-' + 'a' * 64 + '.ext4'
        self.dyalog = '/wasm/assets/dyalog-private/debian.erofs'
        for path in (self.disk, self.gnu, self.dyalog, '/ordinary'):
            file = root / path.lstrip('/')
            file.parent.mkdir(parents=True, exist_ok=True)
            file.write_bytes(self.body)
        self.server = ThreadingHTTPServer(('127.0.0.1', 0), partial(HANDLER, directory=root, base='/ato'))
        self.thread = Thread(target=self.server.serve_forever, kwargs={'poll_interval': .01})
        self.thread.start()
        self.addCleanup(self.server.server_close)
        self.addCleanup(self.thread.join)
        self.addCleanup(self.server.shutdown)

    def request(self, path, value, method='GET'):
        conn = HTTPConnection('127.0.0.1', self.server.server_port, timeout=2)
        try:
            conn.request(method, path, headers={'Range': value})
            response = conn.getresponse()
            return response.status, dict(response.getheaders()), response.read()
        finally:
            conn.close()

    def test_exact_prefixed_disk_slice_and_head(self):
        for disk in (self.disk + '?kwb=2', self.gnu, self.dyalog):
            status, headers, body = self.request('/ato' + disk, 'bytes=3-9')
            self.assertEqual((status, body), (206, self.body[3:10]))
            self.assertEqual(headers['Content-Range'], 'bytes 3-9/20')
            self.assertEqual(headers['Content-Length'], '7')
            self.assertEqual(headers['Cross-Origin-Embedder-Policy'], 'require-corp')
            status, head, body = self.request('/ato' + disk, 'bytes=3-9', 'HEAD')
            self.assertEqual((status, head['ETag'], body), (206, headers['ETag'], b''))

    def test_reject_out_of_bounds_and_multi_range(self):
        for value in ('bytes=4-20', 'bytes=0-1,4-5', 'bytes=8-5'):
            status, headers, body = self.request('/ato' + self.disk, value)
            self.assertEqual((status, headers['Content-Range'], body), (416, 'bytes */20', b''))

    def test_non_disk_static_behavior_and_base_path(self):
        status, _, body = self.request('/ato/ordinary', 'bytes=1-2')
        self.assertEqual((status, body), (200, self.body))
        self.assertEqual(self.request(self.disk, 'bytes=1-2')[0], 404)


if __name__ == '__main__':
    unittest.main()
