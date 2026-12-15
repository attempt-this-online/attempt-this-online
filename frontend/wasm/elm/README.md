# Elm 0.19.1 in the browser

`stage-elm.py` builds the **original Elm 0.19.1 compiler** with the pinned GHC
WASI toolchain in `stage-haskell.py`. The patch narrows the executable to
`elm make src/Main.elm --optimize --output compiled.js`, replaces HTTP with an
explicit offline failure and removes process/file locks in a fresh worker VFS.
It also adapts GHC byte primitives and retains the original x86-64 Elm
integer-literal range on wasm32 (notably `0xFFFFFFFF`, used by core `Array`).
The raw JS and HTML literals are expanded without Template Haskell.

The npm `elm-line` **1.1.0** package pins `Interact.elm` and its `elm.json`.
The stager bundles the source of the ten exact Elm dependencies and a minimal
matching `registry.dat`. The worker fetches only its static assets; there is no package update,
external source download, compiler service, or precompiled user program.
Every run compiles the packages and the user's program in the browser, then
runs the compiler-generated JavaScript in the same disposable Worker via
`importScripts` on a Blob URL (requires WebAssembly and Blob script loading).
The original Node `fs`, `child_process`, `util`, and `readline` wrappers are
replaced, not bundled; there is no Node host dependency at runtime.

The wrapper preserves the prepended `Main` module/`Interact` import, optimized
compilation, port-driven line I/O, UTF-8 conversion, CR/LF/CRLF handling, and
no EOF message. It sends at most one outstanding input line until Elm emits a
`put`, appends a newline per output, and honors active Elm timers. Output is
capped at 128 KiB per stream and the caller owns Stop/timeout. The first
interpreter option, if present, is treated by upstream as an alternative
source filename, not a compiler flag; it can only select seeded `/ATO/code`,
`/ATO/input`, `/ATO/options` or `/ATO/arguments` in this static runtime.
Subsequent options and program arguments are ignored. There is no host FS,
HTTP, DOM, or terminal prompt; compiler and runtime error paths may differ in
file path, Node stack traces, and progress handling. No arbitrary packages,
custom multi-file projects, REPL or Elm UI are provided.

The untouched `languages.json` Elm hello program emits `hello\n`, **not** the
catalog's expected `Hello, World!`. The upstream test explicitly xfails Elm.
This was checked against native Elm 0.19.1 (`@elm_binaries/linux_x64` 0.19.1-0,
SHA256 `77216de6d9d1a85b3c19d898acd2aedc6ed070b8d028ee2480971e6b461734fa`)
and the same pinned `elm-line`, then in sandboxed Chromium with the Wasm
compiler: both exited 0 with `hello\n` stdout and no stderr.

Build: `python3 frontend/scripts/stage-elm.py /tmp/elm-assets`. See
`notices/` and `source/` in the output for license and source provenance.

Test on a static site hosting `wasm/elm-cli.js`, `wasm/wasi-host.js` and the
staged `wasm/assets/elm/` directory:

```sh
ATO_TEST_URL=http://127.0.0.1:8000/ ATO_CHROMIUM=/path/to/chromium \
  node frontend/wasm/elm/smoke-elm.mjs
```

Use `ATO_TEST_CDP` instead of `ATO_CHROMIUM` for an existing browser. The suite
checks the original fixture, UTF-8/CRLF and blank-line input, alternate source
selection, wider-than-32-bit integer expressions and patterns, a real type
error, empty filename status, 128 KiB truncation, and a delayed Elm command.
