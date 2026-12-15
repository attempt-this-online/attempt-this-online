# Husk and Nibbles: private compiler probes

**Local-only.** No whole-implementation redistribution grant verified for either language. This directory contains no interpreter source or binaries. Supply your own permitted source copy; do not copy the resulting assets to a public site. Neither language is registered. There are no downloads in this probe.

## Husk: tested in sandboxed Chromium

From the repository root, using the existing relocated [Haskell cross-toolchain](../haskell/README.md), [browser-hosted GHC assets](../ghchost/README.md) and a private Husk tarball for commit `03b3cf96e93824075cc70cef4bb3fd7242bd2ad0`:

```sh
probe=$(mktemp -d)
ATO_PRIVATE_GOLF=1 python3 frontend/wasm/hsgolf-private/stage.py "$probe/site" \
  --husk /private/husk.tgz --toolchain /private/haskell-cache/toolchain \
  --ghchost-assets /private/staged/wasm/assets/ghchost
python3 -m http.server 8000 --bind 127.0.0.1 --directory "$probe/site"
# In another terminal, with sandboxed Chromium CDP or ATO_CHROMIUM:
ATO_TEST_URL=http://127.0.0.1:8000 ATO_TEST_CDP=http://127.0.0.1:9222 \
  node frontend/wasm/hsgolf-private/smoke.mjs
```

The WASI command runs Barbuz/Husk's original parser, input parser, type inference,
code generator, CLI, and dictionary. The tarball SHA-256 is
`83351f8c765213683385f7d82765b742a72bdbd15c4f5833a62dae045a8e1884`.
WASI GHC 9.10.3.20260731 builds the generator; the existing browser-hosted
GHC 9.14.0.20251101 assets run generated code via the GHC bytecode interpreter.
The port replaces the `runhaskell` child-process handoff with an in-memory
record containing the output filename and original normalized typed arguments.
A modern reserved identifier is renamed; the dictionary is opened at a fixed
VFS path. Runtime source fixes an obsolete as-pattern spelling and suppresses
modern compiler warnings on the two upstream support modules only.

Use the isolated stage root as a whole; `husk` would have the private registry
contract `{ "worker": "husk", "options": true }`. `wasm/husk.js` loads the
sibling generator, dictionary, support modules, WASI host, and adapted GHC
host; shared GHC assets are read via the `wasm/assets/ghchost` symlink rather
than copied. Neither subcommand accesses host files or invokes an external
compiler or process. The worker takes raw `code` and `input` byte arrays and
string arrays for options and program arguments, sends bounded byte chunks on
both channels, and reports `done` (with exit status and truncation flags) or
an infrastructure `error`. The browser caller terminates the worker.

The original runner places `-u`, then user options, then `-f /ATO/code`, then
program arguments. Keep that order: passing `-b` later does not override the
first format (`-u`). Input bytes are supplied, but original generated programs
read typed argv, not stdin. Options such as `-o <file>` and `-tb` have been
exercised. Files are in memory with no persistence; relative paths resolve
at the virtual root, not the native image's `/ATO/context/husk`. A runtime GHC
failure can expose a GHC 9.14 diagnostic or status instead of the native
parent observing only the child's stdout. Target Int/Word are 32-bit.

The original catalog fixture `¨H◄⁰,ω]!` prints the 13 UTF-8 bytes of
`Hello, World!` without a newline. The smoke also checks separately compiled
arithmetic, typed/empty/Unicode argv and custom output path, raw codepage
translation (including NUL and 0xff), parser and CLI option diagnostics,
cancelling a running infinite sequence after bytes arrive, and a fresh worker
after cancellation. Serve only on loopback. Removing a staged site's symlink
does not remove the shared GHC assets.

## Nibbles 1.01: generator not built

Source archive SHA-256 `04febdec8463448daf0cf03e55a2aff11aec94496430946759d56731b79c81cf`. Its `-hs` mode is the proper way to generate `out.hs` without starting subprocesses. No fixture output was claimed or substituted. In an extracted copy of the archive, the cached WASI GHC 9.10 build (`wasm32-wasi-ghc --make nibbles.hs -O0 -w`) failed on `import State` (the native image targets the older *compiler-internal* API) and vendored memoize’s `TyVarBndr ()`/`BndrVis` mismatch. After redirecting those imports to `GHC.Utils.Monad.State.Strict`, passing `-package ghc`, and applying the same binder correction as the HOPS build, `Expr` compiled, but the **Template Haskell dependency loader** failed building `Data.Function.Memoize`: `WebAssembly.compileStreaming(): exports count of 249500 exceeds internal limit of 100000`. This is a build-time Wasm engine/toolchain limit, not a syntax error in a Nibbles program or a missing user permission. No compiled frontend or browser result. A future attempt would need a way to build the memoize splices without loading this oversized module. Generated `out.hs` would still need Nibbles’s library dependencies staged for GHC 9.14 (memoize, split and murmur-hash among them); the plain ghchost profile does not include them.
