/* global importScripts, loadPyodide */
'use strict';

const outputLimit = 128 * 1024;
const post = self.postMessage.bind(self);

function output(type) {
  let total = 0;
  let used = 0;
  const buffer = new Uint8Array(4096);
  const sink = {
    truncated: false,
    flush() {
      if (!used) return;
      const bytes = buffer.slice(0, used);
      post({ type, bytes }, [bytes.buffer]);
      used = 0;
    },
    write(bytes) {
      const count = Math.min(bytes.length, outputLimit - total);
      sink.truncated ||= count < bytes.length;
      for (let offset = 0; offset < count;) {
        const n = Math.min(count - offset, buffer.length - used);
        buffer.set(bytes.subarray(offset, offset + n), used);
        used += n;
        offset += n;
        if (used === buffer.length) sink.flush();
      }
      total += count;
      return bytes.length;
    },
  };
  return sink;
}

const pythonProgram = String.raw`
import importlib, os, runpy, sys, traceback, types
if __ato_readline_shim:
    # File-mode programs may import readline even when they never use it.
    sys.modules['readline'] = types.ModuleType('readline')
sys.argv = __ato_argv.to_py()
os.chdir(__ato_cwd)
sys.path[:0] = __ato_path.to_py()
try:
    if __ato_callable:
        module, attr = __ato_callable.split(':')
        raise SystemExit(getattr(importlib.import_module(module), attr)())
    elif __ato_module:
        runpy.run_module(__ato_module, run_name='__main__')
    else:
        runpy.run_path(sys.argv[0], run_name='__main__')
except SystemExit as error:
    if error.code is None:
        __ato_exit = 0
    elif isinstance(error.code, int):
        __ato_exit = error.code & 255
    else:
        print(error.code, file=sys.stderr)
        __ato_exit = 1
except BaseException:
    traceback.print_exc()
    __ato_exit = 1
finally:
    sys.stdout.flush()
    sys.stderr.flush()
`;

self.onmessage = async ({ data: request }) => {
  self.onmessage = null;
  const stdout = output('stdout');
  const stderr = output('stderr');
  const recipe = request.recipe;
  try {
    const indexURL = new URL('./assets/pyodide-0.27.7/', self.location.href).href;
    importScripts(`${indexURL}pyodide.js`);
    const py = await loadPyodide({ indexURL, jsglobals: Object.freeze(Object.create(null)) });
    if (!recipe) throw new Error('Missing Python recipe');
    if (recipe.packages.length) {
      await py.loadPackage(recipe.packages, { messageCallback: () => {} });
    }
    if (recipe.archive) {
      const response = await fetch(`${indexURL}${recipe.archive}`);
      if (!response.ok) throw new Error(`Could not load ${request.language} (${response.status})`);
      py.unpackArchive(await response.arrayBuffer(), 'tar', { extractDir: '/ato-source' });
    }
    let offset = 0;
    py.setStdin({ read(target) {
      const part = request.input.subarray(offset, offset + target.length);
      target.set(part);
      offset += part.length;
      return part.length;
    } });
    py.setStdout({ write: stdout.write });
    py.setStderr({ write: stderr.write });
    py.FS.mkdirTree('/ATO/context');
    py.FS.writeFile('/ATO/code', request.code);
    py.FS.writeFile('/ATO/input', request.input);
    const { entry } = recipe;
    const script = entry.script === '{code}' ? '/ATO/code' : `/ato-source/${entry.script}`;
    const tokens = {
      '{code}': ['/ATO/code'], '{options}': request.options, '{args}': request.programArguments,
      '{options:f}': [`f${request.options[0] || ''}`, ...request.options.slice(1)],
    };
    const argv = [entry.callable || entry.module || script, ...entry.argv.flatMap(arg => Object.hasOwn(tokens, arg) ? tokens[arg] : [arg])];
    const path = (entry.callable || entry.module) ? ['/ato-source'] : [...new Set([script.slice(0, script.lastIndexOf('/')), '/ato-source'])];
    py.globals.set('__ato_argv', argv);
    py.globals.set('__ato_cwd', recipe.cwd);
    py.globals.set('__ato_path', [...path, ...recipe.paths]);
    py.globals.set('__ato_module', entry.module || '');
    py.globals.set('__ato_readline_shim', recipe.shims.includes('readline'));
    py.globals.set('__ato_callable', entry.callable || '');
    py.globals.set('__ato_exit', 0);
    py.runPython(pythonProgram);
    stdout.flush();
    stderr.flush();
    post({ type: 'done', code: py.globals.get('__ato_exit'), truncated: [stdout.truncated, stderr.truncated] });
  } catch (error) {
    stdout.flush();
    stderr.flush();
    post({ type: 'error', message: String(error) });
  }
};
