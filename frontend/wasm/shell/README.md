# Browser shells (scoped native source builds)

These are GNU Bash 5.3 (upstream release, not the rolling base-image build) and
Zsh 5.9 (the image recipe's version, but with a different build configuration),
compiled by Emscripten 3.1.69. They are **non-interactive shells**, not a Linux
userland. No JavaScript shell parser, shell command allowlist, native command
bridge, or alternate shell implementation is involved.

Each invocation starts a disposable browser Worker with an empty in-memory
filesystem. `/ATO/code`, `/ATO/input`, `/ATO/options`, and `/ATO/arguments` are
installed before launch, with the working directory `/ATO/context`. Zsh also
gets the runner's `/ATO/tmp` and `TMPPREFIX`. Stdin is seekable; stdout and
stderr are separate byte streams capped independently at 128 KiB. Argument
order is the original ATO runner order (`options, /ATO/code, arguments`). ATO
terminates the Worker when its time limit expires. The Wasm heap has a 256 MiB
maximum; the virtual filesystem is separate browser memory, not persisted.

The original parser, builtins, functions, arithmetic, globs, parameter/array
expansions, conditionals and loops remain. Ordinary file redirects, builtin
I/O and in-process script sourcing are in scope. No host files, executables,
processes, sockets, real terminals, or dynamically loaded binary modules.
Treat any feature requiring child processes as unsupported: external commands,
pipelines, background jobs, process substitution, subshells and most command
substitution. Readline, history, job control, network redirections and coprocesses
are disabled in Bash; Zsh has no real termcap database or PCRE module. This is
not a guarantee that every non-process or optional builtin behaves identically
to the Linux build. The smoke suite pins the tested behavior rather than inferring
compatibility from the language name.

## Build and verification

Dependencies: Emscripten 3.1.69 (and `emar`, `emranlib`), host `cc`, GNU make,
Bash, Bison and ordinary Unix build tools. Repository-root commands:

```sh
python3 frontend/scripts/stage-shell.py /tmp/shell-web/wasm/assets/shell
cp frontend/public/wasm/shell.js /tmp/shell-web/wasm/
printf '<!doctype html><title>Shell smoke test</title>\n' > /tmp/shell-web/index.html
python3 -m http.server 8000 --bind 127.0.0.1 --directory /tmp/shell-web
# In another terminal, with the frontend's npm dependencies installed:
ATO_TEST_URL=http://127.0.0.1:8000 node frontend/wasm/shell/smoke.mjs
```

Use `--language bash` or `--language zsh` to build one interpreter, and pass the
selected ID to `smoke.mjs`. Set `ATO_TEST_CDP` to an existing sandboxed Chromium
endpoint, or `ATO_CHROMIUM` to a custom Chromium executable. Source archives are
SHA-256 verified; set `ATO_SHELL_SOURCE_CACHE` to their parent directory to
build offline. The staged Bash corresponding-source bundle contains the exact
GNU archive and the browser build files. To rebuild Bash from that bundle,
extract it, enter `ato-shell/`, and set `ATO_SHELL_SOURCE_CACHE="$PWD/sources"`
when invoking `stage-shell.py --language bash`.
