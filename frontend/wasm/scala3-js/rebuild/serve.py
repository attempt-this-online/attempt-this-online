#!/usr/bin/env python3
"""Serve only the allowlisted files prepared by prepare.py, on IPv4 loopback."""
import argparse
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path


parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("site", type=Path)
site = parser.parse_args().site.resolve(strict=True)
lock = json.loads((Path(__file__).resolve().parents[1] / "assets.lock.json").read_text())
allowed = {"/", "/build-manifest.json", "/linker-ir.json", "/linker-ir.pack"}
allowed.update("/" + name for name in lock["bridge_sources"])
allowed.update("/deps/" + name for name in lock["bridge_build_inputs"]["maven"])
allowed.update("/dist/toolchain/" + name for name in lock["engine_assets"])


class Handler(SimpleHTTPRequestHandler):
    def do_GET(self):
        if self.headers.get("Host") != f"127.0.0.1:{self.server.server_port}" or self.path not in allowed:
            self.send_error(404)
            return
        super().do_GET()

    def do_HEAD(self):
        self.send_error(405)

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("Content-Security-Policy", "default-src 'none'; script-src 'self' data: 'wasm-unsafe-eval'; "
                         "connect-src 'self' data:; worker-src 'self'; base-uri 'none'; form-action 'none'")
        super().end_headers()


with ThreadingHTTPServer(("127.0.0.1", 0), lambda *args: Handler(*args, directory=site)) as server:
    print(server.server_port, flush=True)
    server.serve_forever()
