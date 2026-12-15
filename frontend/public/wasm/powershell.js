"use strict";

const assetURL = new URL('./assets/powershell/_framework/', self.location.href);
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

// Boot needs only its same-origin asset directory. User source is evaluated after boot.
const networkFetch = self.fetch.bind(self);
let booting = true;
self.fetch = (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input, self.location.href);
  if (!booting || url.origin !== assetURL.origin || !url.pathname.startsWith(assetURL.pathname) ||
      (init?.method ?? (input instanceof Request ? input.method : 'GET')) !== 'GET') {
    return Promise.reject(new Error('PowerShell network access is disabled'));
  }
  return networkFetch(input, { ...init, credentials: 'omit', redirect: 'error' });
};

self.onmessage = async ({ data: request }) => {
  // Mono's classic-worker bootstrap uses a cleared message handler to identify the
  // parent runtime rather than waiting indefinitely as a .NET pthread worker.
  self.onmessage = null;
  const channels = [output('stdout'), output('stderr')];
  try {
    if (request?.language !== 'powershell') throw new Error('Unsupported PowerShell language');
    if (!(request.code instanceof Uint8Array) || !(request.input instanceof Uint8Array)) {
      throw new Error('Source and stdin must be Uint8Array');
    }
    const validArgs = args => Array.isArray(args) && args.every(x => typeof x === 'string' && !x.includes('\0'));
    if (!validArgs(request.options) || !validArgs(request.programArguments)) {
      throw new Error('Invalid interpreter options or program arguments');
    }
    for (const [index, option] of request.options.entries()) {
      const flag = option.toLowerCase();
      if (!['-noprofile', '-nologo', '-noninteractive'].includes(flag) &&
          !(flag === '-file' && index === request.options.length - 1)) {
        const bytes = new TextEncoder().encode(`Unsupported browser PowerShell flag: ${option}\n`);
        channels[1].write(bytes);
        self.postMessage({ type: 'done', code: 64, truncated: channels.map(sink => sink.truncated) });
        return;
      }
    }
    const { dotnet } = await import(new URL('dotnet.js', assetURL).href);
    const runtime = await dotnet.withDiagnosticTracing(false).create();
    runtime.setModuleImports('ato', { write: (channel, bytes) => channels[channel].write(bytes) });
    const api = await runtime.getAssemblyExports('PowerShellBrowser.dll');
    booting = false;
    const code = api.Ato.PowerShellBrowser.Run(request.code, request.input, request.programArguments);
    self.postMessage({ type: 'done', code, truncated: channels.map(sink => sink.truncated) });
  } catch (error) {
    self.postMessage({ type: 'error', message: error?.message || String(error) });
  }
};
