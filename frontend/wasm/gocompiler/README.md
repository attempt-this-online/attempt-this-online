# Go in the browser (`go`)

The `go` worker runs the **official Go 1.27.4 compiler and linker**, both
cross-built to `GOOS=wasip1 GOARCH=wasm CGO_ENABLED=0`. It compiles submitted
source with `cmd/compile`, links a WASI executable with `cmd/link`, and runs
that executable in a fresh virtual filesystem, all in one disposable Worker.
This does not implement `go_gcc` (gccgo), and does not use a remote compiler.

## Rebuild and test

From the repository root, on Linux x86_64 or aarch64 with curl and Python 3.12+:

```sh
python3 frontend/scripts/stage-gocompiler.py /tmp/ato-go-test/wasm/assets/gocompiler
cp frontend/public/wasm/{gocompiler,wasi-host}.js /tmp/ato-go-test/wasm/
python3 -m http.server 8000 --bind 127.0.0.1 --directory /tmp/ato-go-test
```

In another terminal, with the frontend's npm dependencies installed, run as
an unprivileged user with a sandbox-capable Chromium:

```sh
ATO_TEST_URL=http://127.0.0.1:8000/ ATO_CHROMIUM=/path/to/chromium \
  node frontend/wasm/gocompiler/smoke.mjs
```

The stage verifies the [official Go release distribution](https://go.dev/dl/#go1.27.4)
for the build host against its published SHA-256, then rebuilds all Wasm and
archive outputs from its `src` tree. It takes no precompiled browser assets.
The matching [upstream source release](https://go.dev/dl/go1.27.4.src.tar.gz)
has SHA-256 `73cfb8571aec0c01177687db87163d46aa20e9779672772891aa17654d9a6099`.
Set `ATO_GOCOMPILER_SOURCE_CACHE` to a directory with the pinned Linux archive for
an offline rebuild. The Go subprocesses disallow module proxy/toolchain
fetching. Go's BSD license, patent notice, and separate source-tree dependency
notices are copied under `notices/`.

`go list -trimpath -export std` cross-builds the target archives offline. The
stage indexes the exported archives with a little-endian 32-bit JSON header
length, an ordered JSON table of `[importPath, byteLength]`, then the archive
bytes in that order. The worker exposes those bytes only to the compiler/linker
and builds their import configuration from the index. Two independent Linux
amd64 stages in separate directories produced these identical outputs:

| Asset | Compressed bytes | SHA-256 |
| --- | ---: | --- |
| `compile.wasm.gz` | 10,485,809 | `80ab514ded52a4330901082b070a7217bd89e659b5cd62ec6cb5bca3ab169c95` |
| `link.wasm.gz` | 3,253,652 | `b95fd7bc2cccd1d6754b22693f7591e29aa263ffd482c152e23517b5b00a1e56` |
| `stdlib.pack.gz` | 33,518,969 | `6cddc5dd5eb819cb5127afafaa13c4f2a44d314b47414f26881541d39c3f3336` |

A run fetches about 45 MiB of static assets before HTTP caching. The 370 target
archives occupy about 137 MiB uncompressed; their VFS files are views into the
one decompressed pack rather than copies. A run uses fresh tool and program
instances even when the network assets are cached.

## Scope and limits

- One `package main` source file, pure Go; the WASI-targeted standard library is
  bundled. Compile/link are real, but this is not the `go` module/build driver:
  no external packages (including the image's rolling `golang.org/x/exp`),
  dependency downloads, assembly/source sidecars, arbitrary `//go:embed` paths,
  or cgo. Some platform-specific standard-library APIs are unavailable.
- Flags: `-trimpath` and `-trimpath=true`; `-gcflags=` with whitespace-separated
  `-N`, `-l`, `-B`, `-e`, `-m`, or `-m=2` (no package selectors). Other options
  report a diagnostic and fail instead of being silently dropped.
- Guest `argv[0]` is `/ATO/exe` rather than a random native Go temp path. The
  guest gets byte stdin, program arguments, `/ATO/code`, `/ATO/code.go`,
  `/ATO/input`, writable VFS, and cwd `/ATO/context`. The former native runner's
  `go.mod`, `go.sum`, and toolchain cache are not guest files. As with `go run`,
  nonzero guest exit produces `exit status N` on stderr and runner status 1.
- The shared WASI host grants no host files, sockets, child processes, network,
  native threads, or native dynamic libraries. Go goroutines and clock polling
  work on the Worker thread; FD polling is unsupported. Without shared memory,
  waiting on a WASI timer occupies the Worker thread until the clock deadline or
  Worker termination. This is not a POSIX host.
- Stdout and stderr are capped independently at 128 KiB. Writable VFS allocation
  is capped at 32 MiB per command by `wasi-host.js`. Go Wasm linear memory is
  capped at 512 MiB per compiler/linker instance and 256 MiB for the program;
  these are not total browser-memory bounds. The caller owns the wall-clock
  timeout and cancels execution by terminating the Worker.
