// Private compatibility experiment for the pinned upstream K CLI; not a catalog worker.
'use strict';
const ktyeAssetBase = new URL(self.ktyeAssetPath ?? './', self.location.href);
importScripts('./webvm-cli.js', new URL('k.js', ktyeAssetBase).href);

const validArgs = args => Array.isArray(args) && args.every(a => typeof a === 'string' && !a.includes('\0'));
self.onmessage = async ({ data }) => {
  self.onmessage = null;
  const out = output('stdout'), err = output('stderr');
  try {
    if (data?.language !== 'k_ktye') throw new Error('Unsupported K runtime language');
    if (!(data.code instanceof Uint8Array) || !(data.input instanceof Uint8Array)) {
      throw new Error('Source and stdin must be Uint8Array');
    }
    if (!validArgs(data.options) || !validArgs(data.programArguments)) {
      throw new Error('Invalid interpreter options or program arguments');
    }
    let status;
    const k = await createKtye({ locateFile: name => new URL(name, ktyeAssetBase).href,
      thisProgram: 'k', noInitialRun: true, noFSInit: true, onExit: n => { status = n; } });
    setupEmscriptenFS(k.FS, data, out, err);
    // Upstream executes .k arguments and treats extensionless arguments as data.
    // Preserve the request file and exact bytes; expose a second name for the CLI.
    k.FS.symlink('/ATO/code', '/ATO/code.k');
    const argv = [...data.options, '/ATO/code.k', ...data.programArguments];
    // The first -e ends processing, optionally evaluating its successor. Do not
    // turn the caller's final, intentionally operandless -e into an expression.
    if (!argv.includes('-e')) argv.push('-e');
    k.callMain(argv);
    if (status === undefined) throw new Error('K did not report exit status');
    out.flush(); err.flush();
    self.postMessage({ type: 'done', code: status & 255, truncated: [out.truncated, err.truncated] });
  } catch (e) {
    out.flush(); err.flush();
    self.postMessage({ type: 'error', message: String(e) });
  }
};
