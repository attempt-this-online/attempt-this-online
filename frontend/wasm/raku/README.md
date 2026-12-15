# Raku — local-only MoarVM probe

**Not staged or registered.** This exercises genuine Rakudo on MoarVM, not a
Raku substitute. Do not copy the candidate binaries into `public`, or point the
application at the vendor's assets at run time.

## Evidence and redistribution gate

- ATO's Linux recipe defaults to Rakudo **2023.12-01**. The browser candidate is the
  single-threaded Emscripten wasm32 build from
  [FCO/Raku-Playground `cc60651d102b10ebc877e0a1cbc09d3da9b1dd0e`](https://github.com/FCO/Raku-Playground/tree/cc60651d102b10ebc877e0a1cbc09d3da9b1dd0e/docs).
  Its [introducing commit](https://github.com/FCO/Raku-Playground/commit/13cc1fa666db98b10182b3c7721a0750c7b2d933)
  identifies **Rakudo 2026.05**, confirmed by `$*RAKU.compiler` in Chromium.
  `$*VM.version` reports `v2026.04.26.gf.2.e.25.d.78.d`, identifying the clean
  MoarVM base [f2e25d78d582fb6d2efde874e2f0fd785023ae52](https://github.com/MoarVM/MoarVM/commit/f2e25d78d582fb6d2efde874e2f0fd785023ae52),
  not 2026.05 MoarVM. The Rakudo 2026.05 release requests NQP 2026.05; the exact
  NQP revision and Emscripten SDK version used for this artifact are not established.
- The Wasm binary includes `--build=aarch64-apple-darwin --host=wasm32-unknown-emscripten
  --cc=emcc --ld=emcc --ar=emar --no-jit --no-mimalloc --c11-atomics` in its configure
  strings. The [author's change summary](https://www.irccloud.com/pastebin/raw/jhXLg1EE)
  lists modifications to MoarVM `build/setup.pm`, `Configure.pl` and `build/Makefile.in`,
  new libuv and dyncall Wasm compatibility files, and a libtommath patch.
  The pinned Playground repository includes generated artifacts but not these changes,
  their pinned dependency revisions, or build/packaging commands. A source tree for
  the unmodified MoarVM base is **not** the corresponding modified source.
- [MoarVM](https://github.com/MoarVM/MoarVM/blob/f2e25d78d582fb6d2efde874e2f0fd785023ae52/LICENSE),
  [NQP](https://github.com/Raku/nqp/blob/2026.05/LICENSE),
  [Rakudo](https://github.com/rakudo/rakudo/blob/2026.05/LICENSE) and
  [Playground](https://github.com/FCO/Raku-Playground/blob/cc60651d102b10ebc877e0a1cbc09d3da9b1dd0e/LICENSE) use Artistic 2.0.
  Sections 4 and 6 require a modified-source distribution path for a modified
  binary. Playground's own license is not evidence that these requirements have
  been met for the VM, or a replacement for the bundled native-dependency and
  Emscripten notices. Included dependencies must also have their own licensing
  checked (at least libuv, dyncall and libtommath are evidenced by the change summary).
- The preload bundles Raku/NQP bytecode plus an arm64 macOS `.dylib` that is not
  executable by wasm32. The bundle should be rebuilt rather than relying on that
  incidental binary. Unblock by obtaining the full corresponding modified source,
  dependency/SDK pins and notices, or independently rebuilding the source port with
  equivalent runtime tests and publishing the documented changes under Artistic 2.0.

## Loopback-only verification

Acquire the pinned repository archive or checkout locally. `artifacts.json`
records the exact archive SHA-256 and the three loaded assets' hashes and lengths.
The server requires already-acquired local files, verifies the hashes, and serves
only a disposable copy on loopback. It never writes to the app's public tree.

```sh
python3 frontend/wasm/raku/serve-local.py /path/to/Raku-Playground/docs
# In another terminal, with the frontend's Node dependencies installed:
node frontend/wasm/raku/smoke-local.mjs
# For root-run tooling, point ATO_TEST_CDP at an already-running sandboxed
# Chromium started as an unprivileged user. Use ATO_CHROMIUM to select a
# local browser executable when not using CDP.
```

The hosted size would be 68,284,318 bytes before HTTP compression. The
probe launches a fresh worker and VFS for each run, uses the runner's
`/ATO/context`, `/ATO/code`, `/ATO/input` and argv layout, and emits raw stdout
and stderr with separate 128 KiB caps. The browser owns termination and the run
budget. No vendor or host execution API is used. Network APIs used by the glue
are disabled after same-origin startup. This is single-threaded with no JIT or
specialization worker. Native calls, subprocesses, sockets, real threads, system
files, and external Raku modules are not supported or validated by this probe.
