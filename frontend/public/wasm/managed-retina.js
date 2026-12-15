"use strict";

const assetURL = new URL('./assets/managed/retina/_framework/', self.location.href);
const outputLimit = 128 * 1024;

function output(type) {
  let total = 0;
  return {
    truncated: false,
    write(source) {
      const count = Math.min(source.length, outputLimit - total);
      this.truncated ||= count < source.length;
      if (count > 0) {
        const bytes = source.slice(0, count);
        self.postMessage({ type, bytes }, [bytes.buffer]);
        total += count;
      }
    },
  };
}

self.onmessage = async ({ data: request }) => {
  self.onmessage = null;
  const channels = [output('stdout'), output('stderr')];
  try {
    if (request?.language !== 'retina') throw new Error('Unsupported managed language');
    if (!(request.code instanceof Uint8Array) || !(request.input instanceof Uint8Array)) {
      throw new Error('Source and stdin must be Uint8Array');
    }
    const validArgs = args => Array.isArray(args) && args.every(x => typeof x === 'string' && !x.includes('\0'));
    if (!validArgs(request.options) || !validArgs(request.programArguments)) {
      throw new Error('Invalid interpreter options or program arguments');
    }
    const { dotnet } = await import(new URL('dotnet.js', assetURL).href);
    const runtime = await dotnet.withDiagnosticTracing(false).create();
    runtime.setModuleImports('ato', { write: (channel, bytes) => channels[channel].write(bytes) });
    const api = await runtime.getAssemblyExports('RetinaBrowser.dll');
    const code = api.Ato.RetinaBrowser.Run(request.code, request.input, request.options, request.programArguments);
    self.postMessage({ type: 'done', code, truncated: channels.map(sink => sink.truncated) });
  } catch (error) {
    self.postMessage({ type: 'error', message: error?.message || String(error) });
  }
};
