# OCaml browser profile

`stage-ml.py` builds the OCaml 5.3.0 source archive (SHA-256 pinned in the
stage script) twice: the host build produces the real OCaml `ocaml` bytecode
program and its matching `.cmi` standard-library interfaces; Emscripten 3.1.69
builds the OCaml `ocamlrun` bytecode VM to Wasm. User code is compiled by the
embedded OCaml compiler and executed by this Wasm VM; it is not translated to
JavaScript and it does not use a remote compiler. OCaml's LGPL-2.1 license and
linking exception and Debian's Emscripten notices are staged alongside the assets.

The compatibility changes are inspired by the documented
[ocaml-emcc 1.0.3 port](https://github.com/rboudrouss/ocaml-emcc/tree/1.0.3/share/recipes/ocaml):
keep one domain, commit already-writable Wasm memory without native page
protection, and wrap host bytecode `DATA` integer literals to the target width on
load. User `Marshal` data does not opt into this conversion. The VM uses
single-threaded libc stubs, with no SharedArrayBuffer/cross-origin isolation
requirement.

Each invocation mounts a fresh virtual filesystem, changes to `/ATO/context`,
creates `/ATO/code`, `/ATO/input`, `/ATO/options` and `/ATO/arguments`, redirects
seekable stdin from `/ATO/input`, and invokes OCaml with `options`, `/ATO/code`,
then `programArguments`. The upstream CLI handles switches and errors, and the
worker keeps binary stdout/stderr with independent 128 KiB limits. The caller
terminates the dedicated worker on timeout or cancellation.

This is a pinned browser build rather than Arch's rolling version. The target
has 31-bit `int` / 32-bit `nativeint`; it is not the 64-bit Linux runtime.
It does not offer OS sockets, subprocess execution, parallel domains or system
threads, dynamic C libraries, external packages, or the Linux Unix library. No
host filesystem mounts are provided. The asset set includes the regular OCaml
standard library; optional `#load` libraries such as `str.cma` are not bundled.
The Wasm memory ceiling is 256 MiB; this does not bound the browser's own JS/FS
memory, which lives in the disposable worker.

## Build and regression test

With Emscripten 3.1.69 (Debian trixie), GNU make, a host C toolchain, `curl` and
Python 3.11 or newer:

```sh
python3 frontend/scripts/stage-ml.py /tmp/ocaml-site/wasm/assets/ml
cp frontend/public/wasm/ml-ocaml.js /tmp/ocaml-site/wasm/
printf '<!doctype html><title>OCaml</title>' >/tmp/ocaml-site/index.html
python3 -m http.server 9418 --bind 127.0.0.1 --directory /tmp/ocaml-site
```

With the frontend dependencies installed, run in a second shell using an
unprivileged Chromium account or pass `ATO_TEST_CDP` for an already-running
sandboxed Chromium:

```sh
ATO_CHROMIUM=/path/to/chrome node frontend/wasm/ml/smoke.mjs
```

The smoke suite checks the original catalog hello-world, argument and option
ordering, stdin bytes and a binary file round-trip, per-run filesystem
isolation, errors, early exits and independent output limits.
