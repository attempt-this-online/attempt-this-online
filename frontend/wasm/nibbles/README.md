# Nibbles 1.01 in the browser

The worker runs the **original Nibbles 1.01 parser, type analysis and Haskell
generator** compiled to WASI, then runs the generated `out.hs` with the
[browser-hosted GHC](../ghchost/README.md) bytecode interpreter. Both steps
happen in one fresh worker. There is no source-specific fixture shortcut,
network compiler, subprocess, guest-writable Wasm loader, or host filesystem.

## Compatibility

- Like ATO, the source is passed to Nibbles as a `.nbl` file. Source and stdin
  are bytes, not JS text. Stdin is finite and only consumed by the emitted
  program. Program arguments use Nibbles's numeric, quoted, list and tuple
  forms, not shell words.
- Default execution, `-r`, `-simple`, `-e`, `-v`, `-hs` and `-c` use the
  original generator's option handling; unsupported flags are rejected.
  The output files of `-hs` and `-c` go to the ephemeral VFS and are not
  downloadable in this profile. Binary `.nbb` source is not inferred.
- The generator's original diagnostics, including its nibble count, still
  appear on stderr. Default mode now executes bytecode, not native `ghc -O`;
  expensive programs that depend on full laziness can run much slower, as
  with upstream `-r`. Both stages use 32-bit Wasm `Int`/`Word` rather than
  native 64-bit values. The compiler versions are GHC 9.10.3.20260731 (build
  the generator) and GHC 9.14.0.20251101 (execute emitted Haskell in browser).
- A fresh worker owns all state. The caller implements Stop/timeout by
  terminating it. Stdout and stderr each retain the first 128 KiB across
  both phases. Each GHC runtime has a 192 MiB heap and 256 MiB Wasm memory
  limit, not a cap on total browser memory. The shared GHC compiler is still
  a large cold download. The additional generator is about 4.3 MiB raw.

## Reproduction

Use the already relocated toolchain created by `stage-haskell.py` and the
assets created by `stage-ghchost.py`; the Nibbles stage doesn't duplicate or
rebuild either compiler. By default, staging downloads and verifies the six
archives pinned in [sources.json](sources.json). To stage offline, set
`ATO_NIBBLES_SOURCE_CACHE` to an external directory containing those six regular
files named exactly as the keys in the manifest. The directory is read-only
for staging. Missing, symlinked, or incorrect files fail without a network
fallback. This setting is independent of `ATO_HASKELL_CACHE`.

From the repository root:

```sh
python3 frontend/scripts/stage-nibbles.py /tmp/site/wasm/assets/nibbles
# Supports --haskell-cache PATH (default: frontend/.next/cache/ato-haskell).
cp frontend/public/wasm/{nibbles,wasi-host}.js /tmp/site/wasm/
# Place the staged browser GHC in /tmp/site/wasm/assets/ghchost and add index.html.
# Serve /tmp/site, with script-src 'self' 'wasm-unsafe-eval', worker-src 'self',
# and connect-src 'self' on both the page and worker.
ATO_TEST_URL=http://127.0.0.1:8000 ATO_TEST_CDP=http://127.0.0.1:9222 \
  node frontend/wasm/nibbles/smoke.mjs
```

Linux x86_64, Python 3.11+, curl and Node (tested 22). `ATO_CHROMIUM` can launch
Chromium directly rather than using a CDP endpoint; use a sandbox-capable
unprivileged user. The stage takes a new or empty destination, performs all work in a
temporary directory under its parent, and installs the completed bundle.

## Licensing and adaptation

- Nibbles core: [Darren Smith, MIT, release commit `2e6c9dd`](https://github.com/darrenks/nibbles/tree/2e6c9dd77fafd1b15273c29b16062804b1fa07c9).
  The stage verifies the 14 runtime `.hs` files against the SHA-256-pinned 1.01
  release tarball. No test assets, binaries, or macOS metadata from that
  tarball are shipped.
- The runtime dependencies are the release's BSD dlist 1.0, split 0.2.3.4,
  murmur-hash 0.1.0.10, and memoize 1.1.1 with the release's `Integer`
  cache change. The stage verifies all included identical dependency files
  against pinned Hackage sources and keeps all four Hackage notices. It uses
  boot-library bytestring, not the vendoring suggestion from the release.
- Patches switch `State` to the public strict transformers API, add one
  type annotation, adapt memoize's Template Haskell binder, reorder its
  `Integer` instance after the list splice it needs, and remove only the
  native process handoff. GHC expands the original dependency splices at
  **staging time** without linking the giant compiler library. The browser
  uses those actual expanded declarations, the modern CPP branches, and the
  original library functions, so it needs neither CPP nor Template Haskell.
- Keep `source/` and `notices/` next to **both** staged assets. Nibbles ships
  its patched source, exact input pins, stage script, and the build
  toolchain's runtime notices (including libffi-wasm) with the matching GMP
  and WASI libc sources.
  See the [Haskell WASI toolchain](../haskell/README.md) and
  [browser GHC](../ghchost/README.md) for runtime sources and relinking.
