# Picat 3.6#8 browser build

The upstream [Picat 368 source release](https://picat-lang.org/download/picat368_src.tar.gz)
is compiled in Emscripten 3.1.69 to a WebAssembly Worker runtime. It is the upstream
compiler and TOAM bytecode interpreter, not a syntax subset or Linux emulator.
This uses upstream 32-bit terms on Wasm32 instead of the Linux x86-64 build's
64-bit terms. The range of immediate integers and internal addresses differs;
Picat's arbitrary-precision integers are still available. No subprocesses,
native external solvers, host file access, or network APIs are supplied.

The runtime mounts the original `lib` directory in `/opt/picat/lib`, maps the
exact code bytes to `/ATO/code.pi`, changes into `/ATO/context`, and uses a
seekable `/ATO/input` as standard input. Each run has a fresh Worker and virtual
filesystem, with interpreter options followed by the script name and script
arguments. Output is delivered as raw bytes with separate 128 KiB caps for
stdout/stderr. Wasm memory is bounded at 512 MiB; cancellation and time limits
are enforced by terminating the Worker from the host.

The catalog's original `main => printf("Hello, World!").` writes exactly
`Hello, World!` without LF in the upstream 368 Linux binary as well as this
port. `printf` has no implicit trailing LF; the catalog's LF is not added by
the Worker. To add LF explicitly in Picat, use `println`. The exact
[Linux archive](https://picat-lang.org/download/picat368_linux64.tar.gz) had
SHA-256 `bbf394632e10e06ca2ed9ca73d660d145c36a89bc04548b03ee6f5c78d2495a4`;
`picat --version` reported `Picat version 3.6#8`, and `picat code.pi | od -An -tx1`
printed `48 65 6c 6c 6f 2c 20 57 6f 72 6c 64 21` (exit 0).

Rebuild with Python 3.12+, `curl`, `patch`, `make`, and Emscripten 3.1.69:
`python3 frontend/scripts/stage-special.py /path/to/wasm/assets/special`.
The staged `sources/` directory contains the exact upstream archive, build
script, patch and these notes. Picat uses MPL-2.0; the bundled Fast Artificial
Neural Network Library (FANN) is LGPL-2.1-or-later, copyright 2003–2016 Steffen
Nissen; you can rebuild/relink with a substituted FANN via the supplied source
and makefile. Kissat and Espresso notices and the toolchain runtime notices
are under `licenses/`. From the staged package, run
`python3 sources/stage-special.py /path/to/rebuilt-assets` with `licenses/`
next to `sources/`.

Serve a static export containing these assets, then run `ATO_TEST_URL=...
node frontend/wasm/special/smoke.mjs`. `ATO_TEST_CDP` can point at a running
sandboxed Chromium when running the test driver as root.
