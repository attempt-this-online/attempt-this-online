#!/usr/bin/env python3
"""Serve a static ATO export on loopback with the release test headers."""

import argparse
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import os
import re
from urllib.parse import urlsplit


JULIA_CSP = "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'none'; connect-src 'none'"


class Handler(SimpleHTTPRequestHandler):
    extensions_map = {**SimpleHTTPRequestHandler.extensions_map,
                      '.wasm': 'application/wasm', '.mjs': 'text/javascript'}

    def __init__(self, *args, directory, base, **kwargs):
        self.base = base
        self.root = directory
        super().__init__(*args, directory=str(directory), **kwargs)

    def end_headers(self):
        self.send_header('Cross-Origin-Opener-Policy', 'same-origin')
        self.send_header('Cross-Origin-Embedder-Policy', 'require-corp')
        if urlsplit(self.path).path == self.base + '/wasm/julia.js':
            self.send_header('Content-Security-Policy', JULIA_CSP)
        super().end_headers()

    def send_head(self):
        path = urlsplit(self.path).path
        if self.base and not path.startswith(self.base + '/'):
            self.send_error(404)
            return None
        if not Path(self.translate_path(self.path)).resolve().is_relative_to(self.root):
            self.send_error(404)
            return None
        relative = path.removeprefix(self.base)
        if re.fullmatch(r'/wasm/assets/(?:(?:unkernel|dyalog-private)/debian\.erofs|'
                        r'unkernel-gcc/(?:distro-[a-f0-9]{64}\.erofs|root-[a-f0-9]{64}\.ext4))', relative):
            value = self.headers.get('Range')
            if value is not None:
                return self.send_disk_range(value)
        return super().send_head()

    def send_disk_range(self, value):
        file = Path(self.translate_path(self.path))
        try:
            stream = file.open('rb')
        except OSError:
            self.send_error(404)
            return None
        stat = os.fstat(stream.fileno())
        size = stat.st_size
        match = re.fullmatch(r'bytes=([0-9]{1,16})-([0-9]{1,16})', value)
        lo, hi = map(int, match.groups()) if match else (size, size)
        if not 0 <= lo <= hi < size or hi - lo + 1 > 4 * 1024**2:
            stream.close()
            self.send_response(416)
            self.send_header('Content-Range', f'bytes */{size}')
            self.send_header('Content-Length', '0')
            self.end_headers()
            return None
        stream.seek(lo)
        self.range_remaining = hi - lo + 1
        self.send_response(206)
        self.send_header('Content-Type', 'application/octet-stream')
        self.send_header('Content-Length', str(self.range_remaining))
        self.send_header('Content-Range', f'bytes {lo}-{hi}/{size}')
        self.send_header('Accept-Ranges', 'bytes')
        self.send_header('ETag', f'"{stat.st_mtime_ns:x}-{size:x}"')
        self.end_headers()
        return stream

    def copyfile(self, source, outputfile):
        remaining = getattr(self, 'range_remaining', None)
        if remaining is None:
            return super().copyfile(source, outputfile)
        while remaining:
            chunk = source.read(min(remaining, 256 * 1024))
            if not chunk:
                return
            outputfile.write(chunk)
            remaining -= len(chunk)

    def translate_path(self, path):
        return super().translate_path(path[len(self.base):])

    def list_directory(self, path):
        self.send_error(404)
        return None


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('export', type=Path)
    parser.add_argument('--base-path', default='', help='same project base path used at build time (e.g. /ato)')
    parser.add_argument('--port', type=int, default=0)
    args = parser.parse_args()
    root = args.export.resolve()
    if not (root / 'index.html').is_file():
        parser.error('expected a Next static export directory')
    if not re.fullmatch(r'(/[A-Za-z0-9_-]+)*', args.base_path):
        parser.error('invalid base path')
    serve = partial(Handler, directory=root, base=args.base_path)
    with ThreadingHTTPServer(('127.0.0.1', args.port), serve) as server:
        print(f'http://127.0.0.1:{server.server_port}{args.base_path}/', flush=True)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass


if __name__ == '__main__':
    main()
