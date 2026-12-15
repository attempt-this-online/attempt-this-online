# Knight and oK browser runtime

`frontend/scripts/stage-script.py` builds one shared browser Wasm asset with
Emscripten 3.1.69. It checks SHA-256 of QuickJS 2025-09-13 (second source
archive revision), `knight-lang/javascript` commit
`199c203aa8e4b7917db5a8ca560ad11bda4586f5`, and `JohnEarnest/ok` commit
`97956bf6f2ea795178cd19bd7ae80ebe3a4111de`. The language revisions are the
ATO image recipe pins. License notices ship alongside the Wasm.

This is **not Node**: only the QuickJS engine is linked (no QuickJS OS
bindings), and only pinned original CLI and library code is evaluated as
JavaScript. User programs are supplied to the language interpreters through
`/ATO/code`, not evaluated as JavaScript by the Worker. Knight ESM imports
resolve against the compiled-in modules only. The oK CLI and its local
CommonJS dependencies use private module resolution. Neither interpreter has
access to browser APIs or a host process. Staging downloads are build-time
only; the Worker loads its own static JS/Wasm assets.

- **Knight**: the pinned package ships `./knight` rather than `bin/knight.js`
  named in the ATO shell runner. This port uses that original launcher and
  the same `-f /ATO/code` invocation. Options and program arguments are
  ignored as in ATO. `$` explicitly fails instead of spawning a shell. `P`
  inherits the launcher's one-byte buffer decoding (including replacement
  characters for non-ASCII UTF-8 bytes), stdin newline handling and EOF.
- **oK**: runs the original `repl.js` in file mode with
  `...options /ATO/code ...programArguments`. Options are not reinterpreted
  as browser switches: the CLI takes the first token as a filename, as on
  ATO. The `x` variable gets remaining arguments. Standard input, standard
  output, text/JSON reads and writes (`0:`, `1:`), and directory listing are
  scoped to a disposable in-memory filesystem containing the run's ATO
  files. Like ATO, the working directory is `/ATO/context` and HOME is
  `/ATO/tmp`. Writes are limited to those two directories. There is no host
  filesystem, shell, interactive REPL, or ancillary `/opt` content.
- Both use a fresh Worker per run; the editor has ownership of timeouts and
  cancellation. Each stream has a 128 KiB byte cap. QuickJS is limited to
  128 MiB of tracked heap and 512 KiB of stack; the Wasm memory maximum is
  256 MiB. Generic uncaught exceptions show QuickJS stacks rather than Node
  stacks, and engine-specific resource limits, error messages and random
  sequences need not match Node byte-for-byte.

Run the focused Chromium tests against the static export:

```sh
ATO_TEST_URL=http://127.0.0.1:8000/ ATO_TEST_CDP=http://127.0.0.1:9222 \
  node frontend/wasm/script/test.mjs
```

`ATO_TEST_CDP` is optional when launching sandboxed Playwright Chromium as
an unprivileged user. To test just these two workers, serve a scratch static
tree with an `index.html`, a copy of `frontend/public/wasm/script.js` at
`wasm/script.js`, and stage into `wasm/assets/script/` relative to the tree.
