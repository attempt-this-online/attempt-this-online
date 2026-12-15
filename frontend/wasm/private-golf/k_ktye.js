// Only reuse the CLI host's MEMFS and byte-output helpers; execute original k.c main.
importScripts('./webvm-cli.js', './k.js');
self.onmessage = async ({ data }) => {
  self.onmessage = null;
  const out = output('stdout'), err = output('stderr');
  try {
    let status;
    const k = await createKtye({ locateFile: name => new URL(name, self.location.href).href,
      thisProgram: 'k', noInitialRun: true, noFSInit: true, onExit: n => { status = n; } });
    setupEmscriptenFS(k.FS, data, out, err);
    k.callMain([...data.options, '/ATO/code', ...data.programArguments]);
    if (status === undefined) throw Error('K did not report exit status');
    out.flush(); err.flush();
    self.postMessage({ type: 'done', code: status, truncated: [out.truncated, err.truncated] });
  } catch (e) {
    out.flush(); err.flush(); self.postMessage({ type: 'error', message: String(e) });
  }
};
