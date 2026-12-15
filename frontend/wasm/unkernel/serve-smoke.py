"""Loopback-only Range server for a prepared /ato smoke site, not production."""
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import mimetypes
from pathlib import Path
import re
import sys
from urllib.parse import urlsplit

root = Path(sys.argv[1]).resolve(strict=True)
if not (root / 'ato/index.html').is_file() or not (root / 'ato/wasm/unkernel.js').is_file():
    raise SystemExit('Expected an isolated /ato smoke site')
paths = {'/ato/': root / 'ato/index.html'}
for file in (root / 'ato').rglob('*'):
    if file.is_symlink():
        raise SystemExit(f'Symlink in smoke site: {file}')
    if file.is_file():
        paths['/' + file.relative_to(root).as_posix()] = file


class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        self.serve(True)

    def do_HEAD(self):
        self.serve(False)

    def serve(self, body):
        path = urlsplit(self.path).path
        if path not in paths:
            self.send_error(404)
            return
        file = paths[path]
        total = file.stat().st_size
        value = self.headers.get('Range')
        lo, hi = 0, total - 1
        if value is not None:
            match = re.fullmatch(r'bytes=(\d{0,16})-(\d{0,16})', value)
            if match and match[1]:
                lo = int(match[1])
                hi = min(hi, int(match[2])) if match[2] else hi
            elif match and match[2] and int(match[2]) > 0:
                lo = max(0, total - int(match[2]))
            else:
                lo = total
            if not 0 <= lo <= hi < total:
                self.send_response(416)
                self.send_header('Content-Range', f'bytes */{total}')
                self.send_header('Content-Length', '0')
                self.end_headers()
                return
        count = hi - lo + 1
        self.send_response(206 if value is not None else 200)
        self.send_header('Content-Type', mimetypes.guess_type(str(file))[0] or 'application/octet-stream')
        self.send_header('Content-Length', str(count))
        self.send_header('Accept-Ranges', 'bytes')
        self.send_header('Cache-Control', 'no-store')
        self.send_header('Cross-Origin-Opener-Policy', 'same-origin')
        self.send_header('Cross-Origin-Embedder-Policy', 'require-corp')
        self.send_header('Cross-Origin-Resource-Policy', 'same-origin')
        self.send_header('Content-Security-Policy', "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; connect-src 'self'; worker-src 'self'; base-uri 'none'; form-action 'none'")
        if value is not None:
            self.send_header('Content-Range', f'bytes {lo}-{hi}/{total}')
        self.end_headers()
        if body:
            with file.open('rb') as stream:
                stream.seek(lo)
                try:
                    while count:
                        data = stream.read(min(count, 256 * 1024))
                        if not data:
                            break
                        self.wfile.write(data)
                        count -= len(data)
                except (BrokenPipeError, ConnectionResetError):
                    pass


with ThreadingHTTPServer(('127.0.0.1', 0), Handler) as server:
    print(server.server_port, flush=True)
    server.serve_forever()
