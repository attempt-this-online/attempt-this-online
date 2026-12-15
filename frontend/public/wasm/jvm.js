/* Experimental JavaBox/OpenJDK 21 runner: one isolated VM per dedicated Worker. */
'use strict';

const ASSETS = new URL('./assets/jvm/', self.location.href);
const CAP = 128 * 1024;
const BATCH = 8192;
const encoder = new TextEncoder();
const languageSpec = Object.freeze({
  java: { file: '/ATO/code.java' },
  quipu: { file: '/ATO/code', jar: 'quipu.jar' },
  apl_dzaima: { file: '/ATO/code', jar: 'APL.jar', prefix: ['-c'], suffix: ['-f'] },
});

function output(type) {
  let length = 0;
  let used = 0;
  let buffer = new Uint8Array(BATCH);
  let truncated = false;
  let pending;
  function flush() {
    clearTimeout(pending);
    pending = undefined;
    if (!used) return;
    const bytes = used === BATCH ? buffer : buffer.slice(0, used);
    self.postMessage({ type, bytes }, [bytes.buffer]);
    buffer = new Uint8Array(BATCH);
    used = 0;
  }
  return {
    byte(value) {
      if (value == null) return;
      if (length === CAP) { truncated = true; return; }
      buffer[used++] = value;
      length++;
      if (used === BATCH) flush();
      else if (pending === undefined) pending = setTimeout(flush, 20);
    },
    flush,
    get truncated() { return truncated; },
  };
}

// Java rarely receives more than these limits in ATO; reject oversized framing instead of
// allowing a signed length to wrap or passing a massive request to the VM's tiny argv stack.
function requestBytes(language, options, argv) {
  const values = [language, ...options, ...argv];
  if (values.length > 32768 || values.some(s => s.includes('\0'))) {
    throw Error('JVM arguments contain NUL or exceed 32768 elements');
  }
  const fields = values.map(s => encoder.encode(s));
  const size = fields.reduce((size, field) => size + 4 + field.length, 8);
  if (size > 1024 * 1024) throw Error('JVM arguments exceed 1 MiB');
  const result = new Uint8Array(size);
  const lengths = new DataView(result.buffer);
  let offset = 0;
  function write(field) {
    lengths.setUint32(offset, field.length);
    result.set(field, offset + 4);
    offset += 4 + field.length;
  }
  write(fields[0]);
  lengths.setUint32(offset, options.length);
  offset += 4;
  fields.slice(1, options.length + 1).forEach(write);
  lengths.setUint32(offset, argv.length);
  offset += 4;
  fields.slice(options.length + 1).forEach(write);
  return result;
}

async function run({ language, code, input, options, programArguments }) {
  if (!Object.hasOwn(languageSpec, language)) throw Error('Unsupported JVM runner');
  if (!self.crossOriginIsolated || typeof SharedArrayBuffer !== 'function') {
    throw Error('The experimental JavaBox JVM requires cross-origin isolation (COOP: same-origin and COEP: require-corp).');
  }
  // Do not feed user flags into the VM launcher. The Java bootstrap handles only source
  // compilation flags and a subset of application properties.
  const sourceOptions = [];
  const launcherOptions = [];
  if (language === 'java') {
    for (let i = 0; i < options.length; i++) {
      const option = options[i];
      if (option === '--source' && /^\d+$/.test(options[i + 1] ?? '')) {
        sourceOptions.push(option, options[++i]);
      } else if (/^-D[\w.-]+(?:=[^\0]*)?$/.test(option) &&
                 !/^-D(?:java|javax|sun|jdk|user|os|file|path|line|native)\./.test(option)) {
        sourceOptions.push(option);
      } else {
        throw Error(`JavaBox does not support Java option ${option}`);
      }
    }
    if (sourceOptions.length > 23 || sourceOptions.join('').length > 4096) {
      throw Error('Too many Java VM options');
    }
  } else {
    for (const option of options) launcherOptions.push(option);
  }
  const { file, jar, prefix = [], suffix = [] } = languageSpec[language];
  const config = requestBytes(language, sourceOptions, [...prefix, ...launcherOptions, ...suffix, file, ...programArguments]);
  const jarBytes = jar && fetch(new URL(jar, ASSETS), { credentials: 'omit' }).then(response => {
    if (!response.ok) throw Error(`Cannot load ${jar} (${response.status})`);
    return response.arrayBuffer();
  });
  const [{ default: createJVM }, archive] = await Promise.all([
    import(new URL('javabox-direct.mjs', ASSETS)),
    jarBytes,
  ]);
  const stdout = output('stdout');
  const stderr = output('stderr');
  let stdinOffset = 0;
  await createJVM({
    locateFile: name => new URL(name, ASSETS).href,
    arguments: ['-Duser.dir=/ATO/context', '-Djava.io.tmpdir=/ATO/tmp',
      '-Djava.class.path=/opt/javabox'],
    preRun: [({ FS: fs }) => {
      fs.mkdirTree('/ATO/context');
      fs.mkdirTree('/ATO/tmp');
      fs.mkdirTree('/opt/ato');
      fs.writeFile('/opt/ato/request', config);
      fs.writeFile('/ATO/input', input);
      fs.writeFile('/ATO/code', code);
      if (file !== '/ATO/code') fs.symlink('/ATO/code', file);
      if (jar) fs.writeFile(`/opt/${jar}`, new Uint8Array(archive), { canOwn: true });
      fs.chdir('/ATO/context');
    }],
    stdin: () => stdinOffset < input.length ? input[stdinOffset++] : null,
    stdout: stdout.byte,
    stderr: stderr.byte,
    onExit(code) {
      stdout.flush();
      stderr.flush();
      self.postMessage({ type: 'done', code, truncated: [stdout.truncated, stderr.truncated] });
    },
  });
}

self.addEventListener('message', ({ data }) => {
  run(data).catch(error => self.postMessage({ type: 'error', message: String(error?.message ?? error) }));
}, { once: true });
