# Lua browser runtime

Build from the checkout root with `python3 frontend/scripts/stage-lua.py`.
The script needs Python 3.11+ with tar extraction filters, `curl`, `patch`, and
Emscripten **3.1.69** (available as `emscripten` in Debian trixie). Set `EMCC`
to the path of a matching compiler to override `PATH`. `ATO_LUA_SOURCE_CACHE`
can point to a directory containing the pinned source archives for an offline
rebuild; the default cache is `frontend/.next/cache/ato-lua`. The recipe verifies
both archive hashes. It builds upstream Lua 5.5.1 and LunarModules LuaFileSystem
1.9.0, matching the versions in Arch at the time of writing. ATO's server image
uses rolling `lua` and `lua-filesystem` packages and can drift from these pins.

The classic Worker is `frontend/public/wasm/native-lua.js`. It stages no assets
at runtime except loading `lua.js` and `lua.wasm` from its same-origin
`./assets/native-lua/` directory. Serve the JS and Wasm with their appropriate
content types; no cross-origin isolation or execution network service is needed.
The staged directory includes license notices for both Lua and LuaFileSystem.

- Calls the upstream Lua CLI as `lua [options] -- /ATO/code [arguments]` from
  `/ATO/context`. Stdin is the seekable binary file `/ATO/input`; output is
  binary-safe with a separate 128 KiB cap and truncation flag for each stream.
  A fresh Worker/virtual filesystem is used per run. As in the other runners,
  timeout/cancellation is enforced by the caller terminating the Worker;
  termination can discard buffered output.
- `require('lfs')` and `-l lfs` resolve the compiled-in LuaFileSystem via
  `package.preload`. The smoke fixture checks directory creation/iteration,
  changing directories, and file attributes against the virtual filesystem.
  Emscripten MEMFS is not Linux: file locks do not provide OS coordination,
  hardlinks are not supported, and symlink targets and metadata may differ.
- No host shell, subprocesses, readline, or dynamic native libraries. Local Lua
  files created in MEMFS can still be imported normally. The filesystem is
  ephemeral and separate from the user's real filesystem; the 256 MiB Wasm
  linear memory limit does not cover JS-side MEMFS allocations.

Serve the built `frontend/public` or static export on localhost, then run:

```sh
ATO_TEST_URL=http://127.0.0.1:8000/ ATO_CHROMIUM=/path/to/chromium \
  node frontend/wasm/lua/smoke.mjs
```

The fixture can also connect to an existing sandboxed Chromium via
`ATO_TEST_CDP`. It blocks requests outside the static site and checks binary
stdio, flags/argv, exit status, LuaFileSystem, and truncation.
