# Rust in the browser

`rust` uses a full `rustc` compiled to WebAssembly, not a Rust interpreter or
precompiled examples. The pinned [Weblings builder release][release] reports
`rustc 1.96.0-dev`, `host: wasm32-wasip1`, and `Cranelift version: 0.130.0`.
It translates Cranelift IR to relocatable Wasm using `clif2wasm` and links it in
process using `riwl` and the matching `wasm32-wasip1` Rust stdlib and wasi-libc.
A new classic Worker compiles, links and runs the submitted source using the
existing ATO WASI host. There are no compiler subprocesses, execution services,
third-party runtime requests, shared memory, or COOP/COEP requirements.

The release workflow D7C1A08 documents the fork and the WASI SDK used to build it;
see `licenses/SOURCES.txt`. Compiler and sysroot archive locks are in
`frontend/scripts/stage-rustlang.py`. Assets are only downloaded and
checksum-verified at staging time. Stage extracts the original Wasm and packs
unmodified sysroot file bytes into deterministic gzip assets; the browser
fetches about 41.3 MiB on a cold run (19,849,383 + 23,412,138 bytes when staged
with Python 3.11). The browser compiles the roughly 84 MiB Wasm via streaming;
one run retains the roughly 68 MiB expanded sysroot and its Wasm instances
until its Worker is discarded. System and browser memory limits still apply.

## Compatibility

- Preserves `/ATO/code`, `/ATO/input`, writable `/ATO/context` and `/ATO/tmp`,
  binary stdin and streams, `TMPDIR` and `CARGO_HOME`, argc/argv boundaries and
  explicit guest exit status. Compilation uses empty stdin; the guest reads
  the provided stdin. The guest cannot read compiler state or the sysroot.
- The original rolling beta Linux compiler is not the browser build; Rust's
  own WASI ABI and this experimental Cranelift backend/linker can differ from
  native LLVM rustc (pointer width, `cfg`, available APIs, and codegen features).
- A single binary crate, bundled std, abort-on-panic, WASI Preview 1. Compiler
  options are allowlisted (`--edition`, `--cfg`, `-O`, attached lint levels,
  selected optimization/assertion/overflow `-C` flags). Unsupported options
  fail rather than being ignored. No Cargo dependencies, external libraries,
  proc macro loading, alternative targets, modes that only print or emit
  intermediate files, inline assembly, host network, native processes, or
  threads. This is not a full native Rust environment.
- Compilation failure stops before launch, unlike the shell runner. A compiler
  abort after diagnostics becomes status 1; a guest Wasm trap is reported on
  stderr and becomes status 1 instead of a native signal status. Each stream has
  the ATO 128 KiB cap and the frontend enforces timeout by terminating the Worker.

## Verify in a sandboxed browser

Stage into a disposable static root, not the checkout's generated assets:

```sh
www=$(mktemp -d)
mkdir -p "$www/wasm"
printf '<title>Rust smoke</title>' > "$www/index.html"
cp frontend/public/wasm/{rustlang-wasi,wasi-host}.js "$www/wasm/"
python3 frontend/scripts/stage-rustlang.py "$www/wasm/assets/rustlang"
python3 -m http.server 8000 --bind 127.0.0.1 --directory "$www"
```

In another shell run `node frontend/wasm/rustlang/smoke.mjs
http://127.0.0.1:8000/ <sandboxed-chromium-CDP-URL>`. The smoke checks the unchanged
`languages.json` fixture, clean linking and output, byte I/O including NUL and
non-UTF8, stdout/stderr separation, argv boundaries, compiler options and
errors, writable VFS, status, caps, static-only requests, and worker termination.

[release]: https://github.com/AngelOnFira/wasm-rustc/releases/tag/artifacts-test-7
