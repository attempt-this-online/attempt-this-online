// Only the explicit private leaf supplies J-uby preloads. Ordinary Ruby is unchanged.
'use strict';
importScripts('./ruby.js');

const plainRubyArgv = argv;
const plainRubyFiles = getFiles;
argv = request => {
  if (request.language !== 'j_uby') throw new Error('Unsupported J-uby runtime language');
  const [chdir, ...tail] = plainRubyArgv({ ...request, language: 'ruby' });
  return [chdir, '-r', '/opt/J-uby/fixnum.rb', '-r', '/opt/J-uby/func.rb', ...tail];
};

const preloadURL = new URL('./assets/j-uby-private/preloads.bin', self.location.href);
async function preloads() {
  const response = await fetch(preloadURL, { credentials: 'same-origin', redirect: 'error' });
  if (!response.ok || !response.body) throw new Error('Private J-uby preloads are not staged');
  const reader = response.body.getReader();
  const data = new Uint8Array(8192);
  let length = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return data.subarray(0, length);
      if (length + value.byteLength > data.byteLength) throw new Error('Oversize private J-uby preload overlay');
      data.set(value, length);
      length += value.byteLength;
    }
  } finally { await reader.cancel(); }
}

getFiles = async () => {
  const [baseFiles, extraFiles] = await Promise.all([plainRubyFiles(), preloads()]);
  const files = new Uint8Array(baseFiles.byteLength + extraFiles.byteLength);
  files.set(baseFiles);
  files.set(extraFiles, baseFiles.byteLength);
  return files;
};
