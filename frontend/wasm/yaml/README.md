# yq browser profile

Select `ATO_WASM_PORTS=wasi,yaml`. This stages the original kislyuk yq
4.4.5 wheel and its dependencies, and reuses the site's Pyodide 0.27.7
and jq 1.8.1 builds from `pyodide-0.27.7` and `wasi`. The Linux catalog
image is rolling, so its yq and jq versions can differ. `notices/` contains
the upstream wheel notices; see the WASI profile for jq's notices.

The original CLI receives `yq <options> -f /ATO/code <arguments>` in
`/ATO/context`. The only subprocess it can start is jq, run synchronously
as a WASI command against a fresh VFS. jq sees `/ATO/code`, `/ATO/input`,
and `/tmp`, not host files, sockets, a shell, or OS processes. Edits and
other writes live only in that run. Shell expansion, process substitution,
TTY behavior, and live stdin/FIFOs are not available. The outer application
owns cancellation by terminating the entire Worker.

Unlike subprocess pipes, the bridge reads and transcodes the supplied input
before jq starts. This changes ordering when jq can exit early (including
parse errors concurrent with malformed YAML). The transcoded jq input and
non-JSON output intermediate each have an 8 MiB limit; exceeding either
fails the run. The public stdout and stderr independently retain the first
128 KiB and report truncation. This is not a streaming pipeline or a port of
the native Python subprocess/thread APIs.

## Checks

After staging the profile and starting a static server serving the build, run
`ATO_TEST_URL=http://127.0.0.1:8000/ node frontend/wasm/yaml/smoke.mjs`.
Set `ATO_TEST_CDP` to a private Chromium debugging endpoint, or
`ATO_CHROMIUM` to a sandbox-capable Chromium executable.
