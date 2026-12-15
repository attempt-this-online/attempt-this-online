"""Specialize the pinned upstream dyld to a static browser host (no RPC or eval)."""
def specialize(src):
    def between(s, a, b, replace):
        start = s.index(a)
        return s[:start] + replace + s[s.index(b,start):]
    src = src[src.index('import { JSValManager'):src.index('// node-specific iserv-specific logic')]
    src = src.replace('import { parseRecord, parseSections } from "./post-link.mjs";',
                      'import bridges from "./bridges.mjs";\nimport * as wasi from "./shim.mjs";')
    src = between(src, '// Formats a server.address()', 'export class DyLDBrowserHost', '')
    src = between(src, '// Fulfill the same functionality as DyLDHost', 'class DyLD {', '')
    src = between(src, '    if (isNode) {', '      this.#wasi = new wasi.WASI(\n', '    {\n')
    src = between(src, '      // Fulfill the ghc_wasm_jsffi imports.', '      // Fulfill the rest',
        '      Object.assign(import_obj.ghc_wasm_jsffi, bridges[soname](this.exportFuncs, this, this.#finalizationRegistry));\n')
    src = src.replace('new WebAssembly.Memory({ initial: 1 })', 'new WebAssembly.Memory({ initial: 1, maximum: 4096 })')
    src = src.replace('new wasi.File(new Uint8Array(), { readonly: true })', 'new wasi.File(this.#rpc.input, { readonly: true })')
    return src.replace('wasi.ConsoleStdout.lineBuffered((msg)', 'new wasi.ConsoleStdout((msg)')
