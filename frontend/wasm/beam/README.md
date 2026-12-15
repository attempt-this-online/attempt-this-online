# Browser BEAM

Popcorn 1.0.2 (Software Mansion, Apache-2.0 plus bundled notices), genuine Erlang/OTP 29.0.6
(Ericsson AB and contributors, Apache-2.0), core Emscripten 6.0.2 runtime.
The Elixir CLI/compiler is the official Elixir 1.20.4 / OTP 29 build
(Elixir contributors, Apache-2.0). 05AB1E is the original Mix escript from
Adriandmen/05AB1E revision `1d532f3aad3af265691c9c1bc601c246bfa2944e`
(MIT), including melpon/memoize 1.4.0 (MIT). License texts accompany the assets.
Source URLs and SHA-256 are in `frontend/scripts/stage-beam.py`; Popcorn’s
build and source patches are at https://github.com/software-mansion/popcorn/tree/v1.0.2.
The 05AB1E build pins Memoize to the upstream checked-in lock version, drops
unused development/test dependencies, turns off embedding copies of the shared
Elixir runtime, makes legacy negative-end slices explicit, and disables HTTP.

## Build and run

`python3 frontend/scripts/stage-beam.py /path/to/wasm/assets/beam` requires
`curl`, Python 3.11+ and Erlang/OTP 29 (`erl`, `erlc`; alternatively set
`ATO_OTP_BIN` to their directory). Compiling the OTP application export and
05AB1E is build-time only. End users need just the generated same-origin static
assets and an isolated browser (`COOP: same-origin`, `COEP: require-corp`).
The runtime uses shared Wasm memory with a 256 MiB Wasm heap limit, no JIT,
no native subprocesses, sockets, distribution, dynamic NIF loading or JS host
bridge. The Popcorn core variant does not include native crypto, and only the
OTP applications in Popcorn’s export and the bundled Elixir libraries are present.
Original native versions behind the rolling ATO catalog tags are not established.

Each disposable Worker runs one VM, with byte-capped stdout/stderr (128 KiB each),
private `/ATO/code`, `/ATO/input`, and `/ATO/context` (cwd). An Erlang-level
TTY reader patch feeds the standard OTP/Elixir IO protocol from the finite input
file, including EOF. The frontend terminates the worker for cancel/timeout.
`escript` accepts `-c`, `-i`, `-s`; not debugger/VM flags or user `%%!` VM flags.
Elixir accepts CLI options, not shell-launcher or emulator flags. 05AB1E keeps
its CLI flags and accepts the esolang’s original codepage. No runtime package
installation, input-driven network access, terminal editing or interactive stdin.
