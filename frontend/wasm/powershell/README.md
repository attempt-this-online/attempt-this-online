# PowerShell 7.4.6 in the browser

This opt-in port runs the **PowerShell engine and command assemblies from the
ATO image recipe's PowerShell 7.4.6 Linux release** on single-threaded .NET
browser Mono 10.0.15. It is not the Linux `pwsh` console executable, an emulator,
or a PowerShell-like parser. The stager pins the archive SHA-256 and copies
PowerShell's and .NET's licenses and third-party notices. Build-time Mono.Cecil
0.11.6 is pinned and is not served.

## Compatibility

- Fresh worker and runspace per request. Source is a PowerShell script body;
  the runner passes positional argument strings to it without joining them,
  including empty and Unicode strings. Named CLI parameter interpretation is
  not replicated. UTF-8 text with optional Unicode BOM is supported. Input
  becomes text lines in the standard PowerShell `$input` pipeline. Source and
  stdin bytes are also placed in the private in-memory `/ATO` tree, but no
  shell filesystem provider is registered.
- Supported interpreter flags are `-NoProfile`, `-NoLogo`, `-NonInteractive`
  and optional trailing `-File` (ASCII case-insensitive); file-mode/no-profile/
  non-interactive behavior is already the default. Other flags report status
  64. `exit` sets the low 8 bits of the process-like status. Terminating script
  errors report status 1; individual non-terminating errors may leave status 0.
- PowerShell runs in `ConstrainedLanguage` with an explicit command list:
  `ForEach-Object`, `Where-Object`, `Write-Output`, `Write-Error`,
  `Write-Warning`, `Select-Object`, `Measure-Object`, `Sort-Object`,
  `Group-Object`, `Out-String`, `ConvertTo-Json`, `ConvertFrom-Json`, and
  `Get-Date`, plus selected aliases. Complex .NET objects, classes, method
  calls outside allowed types, remoting, modules, jobs, filesystem providers,
  and interactive terminal and host commands are not supported. This does not
  claim compatibility for every command parameter. Object output is rendered by
  `ToString()` per value, not the Linux CLI's default formatting database.
- Separate 128 KiB UTF-8 stdout and stderr byte caps, each with a truncation bit.
  Wasm linear memory is capped at 256 MiB; ATO owns the wall-time limit and
  terminates the worker. The port stages roughly 37 MB before compression.

## Platform adaptations and boundary

The release assemblies are interpreted as managed IL rather than Linux
ReadyToRun code. `BrowserPlatformPatch.cs` changes the engine's application
base to `/opt/powershell`, disables OS-only event logging, gives `$PID` a
synthetic value of 1, and drops unreachable native callback annotations from
the CIM dependency needed for type metadata. No CIM commands or native Linux
libraries are exposed. A worker does not provide a host subprocess API or host
filesystem. Network access is disabled: boot fetches are limited to the
same-origin bundle without credentials or redirects, and fetch is closed before
running the script. The staged Mono JS bridge only allows the ATO output sink
and Mono's managed-export binder, not global-object access or module import. The
patch matches the exact pinned runtime's bridge and fails closed if it changes.
Do not treat PowerShell language mode alone as a web security boundary.

## Build and smoke-test

Install .NET SDK and the wasm-tools workload set **10.0.404**. The official SDK
archive hash is documented in [the Retina build notes](../managed/README.md).

```sh
export ATO_DOTNET=/path/to/sdk/dotnet
"$ATO_DOTNET" workload install wasm-tools --version 10.0.404
www=$(mktemp -d)
mkdir -p "$www/wasm"
python3 frontend/scripts/stage-powershell.py "$www/wasm/assets/powershell"
cp frontend/public/wasm/powershell.js "$www/wasm/"
printf '<!doctype html><title>PowerShell browser smoke test</title>\n' > "$www/index.html"
python3 -m http.server 8000 --bind 127.0.0.1 --directory "$www"
```

In another shell (with the frontend test dependencies installed):

```sh
ATO_TEST_URL=http://127.0.0.1:8000/ ATO_TEST_CDP=http://127.0.0.1:9222 \
  node frontend/wasm/powershell/smoke.mjs
```

Set `ATO_TEST_CDP` to a sandboxed Chromium endpoint, or omit it and set
`ATO_CHROMIUM` to a sandbox-capable Chromium executable. The smoke test checks
hello-world from the original catalog, the genuine engine version and object
pipeline, stdin/argv/status, errors, byte caps and denied host/browser commands.
Chromium passed with `default-src 'none'; script-src 'self' 'wasm-unsafe-eval';
worker-src 'self'; connect-src 'self'`, without COOP/COEP and without
`'unsafe-eval'`. Serve `.wasm` as `application/wasm`.
