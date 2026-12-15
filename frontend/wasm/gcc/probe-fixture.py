"""Exercise the unmodified c_gcc catalog fixture, using native-hosted tools."""

import json
from pathlib import Path
import subprocess
import sys

repo, gcc_dir, assembler, sdk = (Path(arg).resolve() for arg in sys.argv[1:])
fixture = json.loads((repo / 'languages.json').read_text())['c_gcc']['hello_world']
sysroot = sdk / 'share/wasi-sysroot'
resource = Path(subprocess.check_output([sdk / 'bin/clang', '-print-resource-dir'], text=True).strip())

def run(*argv):
    print('+', *(str(arg) for arg in argv), flush=True)
    subprocess.run(argv, check=True, timeout=30)

Path('code.c').write_text(fixture['code'], encoding='utf-8')
run(gcc_dir / 'cc1', '-nostdinc', '-isystem', gcc_dir / 'include', '-isystem',
    resource / 'include', '-isystem', sysroot / 'include/wasm32-wasip1', '-isystem',
    sysroot / 'include', '-quiet', 'code.c', '-o', 'code.wat')
run(assembler, '-r', '--enable-annotations', 'code.wat', '-o', 'code.o')
# Only the GCC assembler's object and prebuilt WASI libraries reach LLD.
lib = sysroot / 'lib/wasm32-wasip1'
run(sdk / 'bin/wasm-ld', '--max-memory=268435456', lib / 'crt1-command.o',
    'code.o', lib / 'libm.a', lib / 'libc.a',
    resource / 'lib/wasm32-unknown-wasip1/libclang_rt.builtins.a', '-o', 'code.wasm')
output = subprocess.check_output(['node', '--no-warnings', '--input-type=module', '-e', """
import {readFileSync} from "node:fs";
import {WASI} from "node:wasi";
const wasi = new WASI({version: "preview1", args: ["/ATO/exe"], env: {}, preopens: {}});
const instance = await WebAssembly.instantiate(await WebAssembly.compile(readFileSync("code.wasm")),
                                               wasi.getImportObject());
wasi.start(instance);
"""], timeout=30)
assert output == fixture['output'].encode(), (output, fixture['output'])
print('c_gcc catalog fixture passed (native-hosted GCC + WABT + LLD + WASI)')
