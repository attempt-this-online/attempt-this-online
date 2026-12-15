# Julia in the browser: legacy interpreter probe, not a catalog runtime

**Do not stage or register this as ATO's Julia.** The server image installs the
rolling Arch `julia` package; this browser build is an experimental interpreter
from July 2019. This directory contains a local-only regression test for known
programs, not an adapter for untrusted scripts, and ships no upstream binaries.

## What ran in sandboxed Chromium

- Exact unmodified `languages.json` Julia fixture: `Hello, World!`, no newline,
  empty stderr, status 0.
- `VERSION == 1.3.0-DEV.560`, embedded revision
  `42fc4fbd74e30fd66f44e8b8d324ef5376769b6d` (reported as `42fc4fbd74*`,
  branch `kf/wasm4`), wasm32 (`Sys.WORD_SIZE == 32`). The npm package text
  calling it Julia 1.04 does **not** reflect the executable.
- A fresh Worker per case, distinct byte stdout/stderr (including invalid UTF-8
  and NUL), byte stdin, `exit(7)`, argv including empty/flag-shaped/Unicode
  strings, script name `/ATO/code`, cwd `/ATO/context`, `HOME=/ATO/home`, and
  readable `/ATO/input`. Both streams truncate independently at 128 KiB.
- `using LinearAlgebra` fails; CLI options are explicitly rejected.

The shipped `_main` ignored the test's CLI argv and tried to initialize an
interactive REPL. The probe calls the Julia C embedding API and executes the
script with `Base.include_string`; `Base.include` hit an unsupported `jl_load_`
foreign call. The embedded runtime uses `Core.CoreSTDOUT`/`Core.CoreSTDERR` and
initializes stdin to `Base.DevNull`; the probe rebinds `Base.stdin` to a VFS
file. That is not equivalent to a TTY, general Julia package loading, or a full
Unix Julia CLI. Native JIT, libuv, subprocesses, threads, and arbitrary native
`ccall` cannot be assumed. The legacy Emscripten glue also contains JavaScript
execution and browser networking hooks. The probe's isolated loopback server and
CSP are for reproducibility, not a security review or production sandbox.

## Reproduction on a local copy

Use an unprivileged user with a sandbox-enabled Chromium and the frontend's
Playwright dependencies installed. Alternatively use `ATO_TEST_CDP` with a
separate sandboxed Chromium already running on loopback. `ATO_CHROMIUM` selects
an executable when Playwright launches Chromium itself.

```sh
tmp=$(mktemp -d)
curl -fsSL 'https://registry.npmjs.org/@chriskoch/julia-wasm/-/julia-wasm-1.0.4.tgz' -o "$tmp/julia.tgz"
printf '03d0e93196dbeec55946bbe447d4c9b2d244dba15fdd882c750fb33598bf640f  %s\n' "$tmp/julia.tgz" | sha256sum -c -
tar -xzf "$tmp/julia.tgz" -C "$tmp"
node frontend/wasm/julia/probe.mjs "$tmp/package"
rm -r "$tmp"
```

The probe verifies SHA-256 for the three exact upstream files, and serves
those files (~45.8 MB uncompressed), its test worker, and an empty test page
on an ephemeral `127.0.0.1` port. Do not copy these assets to `public/`.

## Why it remains blocked

- **Legacy provenance/redistribution**: the pinned npm tarball's `LICENSE.md`
  contains the Julia MIT terms and links to dependency license terms; it does
  not supply corresponding Julia/runtime dependency source and build inputs.
  The npm repository link (`chris-koch-penn/polylang`) was unavailable. The exact
  commit reported by the binary did not resolve via the JuliaLang, Keno, or
  vtjnash GitHub repositories, including from the surviving
  [`kf/wasm4` history](https://github.com/JuliaLang/julia/tree/07d5785104d3ebc5d249bc9192e370643a5e1176).
  The nearby [Keno experiment at `745c010`](https://github.com/Keno/julia-wasm/tree/745c010a04cbc0acdb4dc6942a5db0182c99ab93)
  does not map that binary to a reproducible build; its scripts use moving
  refs and link GMP/MPFR among other libraries. The tarball's license notice
  alone does not establish linked versions or corresponding source for
  redistribution. The browser build additionally lacks current Julia 1.x
  semantics and bundled standard-library support.
- **Modern route investigated**: [Whisk at `85bad52`](https://github.com/SimonDanisch/Whisk.jl/tree/85bad5224a69c83cbe06c39942d64d2658893fef)
  has actual Julia 1.12.7/1.13.4 runtime components in wasm64, but its documented
  build runs native `julia --trim`, LLVM and `lld` on Linux x86-64 before the
  browser receives a program-specific Wasm image. The browser instantiates
  predetermined exports, not a Julia CLI consuming arbitrary posted source.
  A modern port needs source loading, lowering/interpretation or compilation,
  an appropriate system image and package ABI, plus browser stdio/VFS and
  capability review. The Whisk runtime archives alone do not provide that.

### Follow-up: Whisk's untrimmed interpreter

The paragraph above describes the trimmed AOT path, not all of Whisk. The
[pinned upstream notebook mode](https://github.com/SimonDanisch/Whisk.jl/blob/3bfdc6074f770852d736e02bb799199bf3c59b72/README.md#running-code-the-module-was-not-built-with)
uses `trim = :no` and `include_string` to accept source after the image is
loaded. The separate [modern Julia proof](MODERN.md) records the successful
private Chromium Worker gate on genuine Julia 1.12.7. It does not enable a
catalog runtime or clear the upstream snapshot for redistribution.
