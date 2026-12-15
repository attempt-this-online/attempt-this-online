/* global importScripts, loadPyodide */
'use strict';

const outputLimit = 128 * 1024;

function output(type) {
  const buffer = new Uint8Array(4096);
  let total = 0;
  let used = 0;
  const sink = {
    truncated: false,
    flush() {
      if (!used) return;
      const bytes = buffer.slice(0, used);
      self.postMessage({ type, bytes }, [bytes.buffer]);
      used = 0;
    },
    write(source) {
      const count = Math.min(source.length, outputLimit - total);
      sink.truncated ||= count < source.length;
      for (let copied = 0; copied < count;) {
        const n = Math.min(count - copied, buffer.length - used);
        buffer.set(source.subarray(copied, copied + n), used);
        used += n;
        copied += n;
        if (used === buffer.length) sink.flush();
      }
      total += count;
      return source.length;
    },
  };
  return sink;
}

const invoke = `
import os, sys
sys.path.insert(0, '/rpaheui')
from aheui.aheui import entry_point
from aheui.int.smallint import IntegerTrap
os.chdir('/ATO/context')
sys.argv = __ato_argv.to_py()
try:
    __ato_exit = entry_point(sys.argv) & 255
except IntegerTrap:
    __ato_exit = 136  # native x86-64 SIGFPE on zero divisors and INT64_MIN / -1
except SystemExit:
    os.write(2, b'RpAheui: SystemExit\\n')
    __ato_exit = 134
except Exception as error:
    os.write(2, ('RpAheui: %s: %s\\n' % (type(error).__name__, error)).encode('utf-8', 'backslashreplace'))
    __ato_exit = 134
`;

self.onmessage = async ({ data: request }) => {
  self.onmessage = null;
  const stdout = output('stdout');
  const stderr = output('stderr');
  try {
    if (request?.language !== 'aheui_rpaheui') throw new Error('Unsupported RpAheui language ID');
    if (!(request.code instanceof Uint8Array) || !(request.input instanceof Uint8Array)) {
      throw new Error('Source and stdin must be Uint8Array');
    }
    const validArgs = args => Array.isArray(args) && args.every(arg => typeof arg === 'string' && !arg.includes('\0'));
    if (!validArgs(request.options) || !validArgs(request.programArguments)) {
      throw new Error('Invalid interpreter options or program arguments');
    }
    const indexURL = new URL('./assets/pyodide-0.27.7/', self.location.href).href;
    const sourceURL = new URL('./assets/aheui/rpaheui.tar', self.location.href);
    importScripts(`${indexURL}pyodide.js`);
    const [py, source] = await Promise.all([
      loadPyodide({ indexURL, jsglobals: Object.freeze(Object.create(null)) }),
      fetch(sourceURL).then(response => {
        if (!response.ok) throw new Error(`Could not load RpAheui sources (${response.status})`);
        return response.arrayBuffer();
      }),
    ]);
    py.unpackArchive(source, 'tar', { extractDir: '/rpaheui' });
    py.FS.mkdirTree('/ATO/context');
    py.FS.writeFile('/ATO/code', request.code);
    py.FS.writeFile('/ATO/input', request.input);
    let offset = 0;
    py.setStdin({ read(target) {
      const part = request.input.subarray(offset, offset + target.length);
      target.set(part);
      offset += part.length;
      return part.length;
    } });
    py.setStdout({ write: stdout.write });
    py.setStderr({ write: stderr.write });
    py.globals.set('__ato_argv', ['aheui', '/ATO/code', ...request.options, ...request.programArguments]);
    py.runPython(invoke);
    stdout.flush();
    stderr.flush();
    self.postMessage({ type: 'done', code: py.globals.get('__ato_exit'), truncated: [stdout.truncated, stderr.truncated] });
  } catch (error) {
    stdout.flush();
    stderr.flush();
    self.postMessage({ type: 'error', message: String(error) });
  }
};
