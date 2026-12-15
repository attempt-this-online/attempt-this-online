# Managed browser runtime: Retina

This opt-in port builds the **ATO Retina v1.2.1 C# interpreter**, not a JavaScript
rewrite. The upstream recipe points to the `attempt-this-online/retina` v1.2.1
tag; `stage-managed.py` verifies the tag archive's SHA-256 before building it.
The patch changes the CLI entry point's visibility and adapts redirected stdin to
`/ATO/input`. The Retina interpreter, stage parser, replacements and regexes are
otherwise unmodified. It runs on Microsoft's invariant-globalization, single-
threaded browser Mono/.NET 10.0.15, not the ATO Linux CLI's .NET Core 2.2. Runtime
and Unicode/regex edge cases can therefore differ. A managed exception produces
stderr and status 134; its browser stack trace is not a Linux abort log. Fatal
Mono/runtime failures are reported as worker errors.

Each request gets a fresh worker/runtime and a private in-memory `/ATO` tree,
including `/ATO/code`, `/ATO/input`, `/ATO/options`, `/ATO/arguments` and the
`/ATO/context` working directory. The CLI arguments are options, `/ATO/code`,
then program arguments in that order. Retina reads only the first argument as
its source path (even when it is an option supplied by the user); it does not
parse flags. Streams carry UTF-8 bytes from the managed writers, are capped at
128 KiB each, and report truncation. Native Wasm linear memory is limited to
256 MiB; the caller owns the wall-time limit and termination. No subprocess,
external package, or host filesystem API is provided.

The runtime uses same-origin static JS and Wasm assets. Serve `.wasm` as
`application/wasm`, and allow same-origin scripts/workers and runtime fetches.
Chromium passed with `default-src 'none'; script-src 'self' 'wasm-unsafe-eval';
worker-src 'self'; connect-src 'self'`, without COOP/COEP and without
`'unsafe-eval'`. The assets and license notices are about 3.9 MB uncompressed.

## Build and smoke-test

Install the .NET **10.0.404** SDK and its **10.0.404** workload set, then run the
stager. The SDK and workload versions are checked; the runtime is pinned in the
project file and served alongside its license and third-party notices. The
Linux x64 SDK download and its published SHA-512 are listed in Microsoft's
[.NET release metadata](https://dotnetcli.blob.core.windows.net/dotnet/release-metadata/10.0/releases.json):

- [SDK archive](https://builds.dotnet.microsoft.com/dotnet/Sdk/10.0.404/dotnet-sdk-10.0.404-linux-x64.tar.gz)
- SHA-512 `577d0eb17fec33d029104c5c63a1ab0accc3e28776274abef2218dbac5af18d2109b5406d26b31d76f5c245215e3ba0926a94c20246c672c41847c9e1eb1dc50`

```sh
export ATO_DOTNET=/path/to/sdk/dotnet
"$ATO_DOTNET" workload install wasm-tools --version 10.0.404
www=$(mktemp -d)
mkdir -p "$www/wasm"
python3 frontend/scripts/stage-managed.py "$www/wasm/assets/managed"
cp frontend/public/wasm/managed-retina.js "$www/wasm/"
printf '<!doctype html><title>Retina smoke test</title>\n' > "$www/index.html"
python3 -m http.server 8000 --bind 127.0.0.1 --directory "$www"
```

In another shell after installing the frontend test dependencies:

```sh
ATO_TEST_URL=http://127.0.0.1:8000/ ATO_TEST_CDP=http://127.0.0.1:9222 \
  node frontend/wasm/managed/smoke-retina.mjs
```

Set `ATO_TEST_CDP` to your running Chromium CDP endpoint, or omit it and set
`ATO_CHROMIUM` to a sandbox-capable Chromium executable. The test checks the
unmodified catalog fixture, regex replacement on stdin, the source Latin-1
fallback, argv ordering/empty arguments, stderr/status and byte truncation.
For static frontend integration, include `managed` in `ATO_WASM_PORTS`.

## Other managed languages not enabled by this port

- **Funky2**: the ATO recipe specifies `TehFlaminTaco/Funky2` v1.1. That source
  archive contains no license and the GitHub project metadata gives no license.
  Obtain redistribution permission before bundling a browser build.
- **PowerShell**: the Linux x64 7.4.6 distributable does not establish support
  for the engine and built-in modules on browser Mono. The Retina host is not
  a substitute for PowerShell's native-module and process bridges.
- **Erlang, Elixir, and 05AB1E**: [Popcorn 1.0.0](https://github.com/software-mansion/popcorn/tree/v1.0.0)
  is a credible actual OTP/BEAM Wasm candidate, not AtomVM. The versioned npm
  package provides core/crypto `beam.wasm` and worker glue, not a complete
  ATO boot filesystem. The upstream Erlang/Elixir eval demo requires COOP/COEP;
  its eval interface is not parity evidence for the ATO `escript`, `elixir`, or
  pinned 05AB1E escript. Still needed: stage the OTP/Elixir boot and compiler
  libraries, construct a constrained host without arbitrary JS/OS access,
  bridge byte stdio/argv/exit, and pass the original fixtures with nested-worker
  cancellation. Do not silently substitute AtomVM or an unrelated interpreter.
