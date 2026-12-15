"""Serve locally acquired probe artifacts on loopback; never write into frontend/public."""

import argparse
import functools
import hashlib
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import shutil
import tempfile


HERE = Path(__file__).resolve().parent


class ProbeHandler(SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header('Content-Security-Policy',
                         "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; "
                         "worker-src 'self'; connect-src 'self'; frame-ancestors 'none'")
        self.send_header('X-Content-Type-Options', 'nosniff')
        super().end_headers()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('docs', type=Path, help='Local Raku-Playground docs directory')
    parser.add_argument('--port', type=int, default=8673)
    args = parser.parse_args()
    lock = json.loads((HERE / 'artifacts.json').read_text(encoding='utf-8'))
    with tempfile.TemporaryDirectory(prefix='ato-raku-probe-') as tmp:
        root = Path(tmp)
        assets = root / 'wasm' / 'assets' / 'raku'
        assets.mkdir(parents=True)
        for name, metadata in lock['files'].items():
            target = assets / name
            shutil.copyfile(args.docs / name, target)
            with target.open('rb') as stream:
                sha256 = hashlib.file_digest(stream, 'sha256').hexdigest()
            if target.stat().st_size != metadata['size'] or sha256 != metadata['sha256']:
                parser.error(f'{name} does not match the pinned upstream artifact')
        shutil.copyfile(HERE / 'raku-probe.js', root / 'wasm' / 'raku.js')
        (root / 'index.html').write_text('<!doctype html><title>Local Raku probe</title>', encoding='utf-8')
        handler = functools.partial(ProbeHandler, directory=root)
        with ThreadingHTTPServer(('127.0.0.1', args.port), handler) as server:
            print(f'Listening on http://127.0.0.1:{server.server_port}/', flush=True)
            try:
                server.serve_forever()
            except KeyboardInterrupt:
                pass


if __name__ == '__main__':
    main()
