/* Experimental Kotlin on JavaBox/OpenJDK 21, one VM per dedicated Worker. */
'use strict';

const ASSETS = new URL('./assets/kotlin/', self.location.href);
const JVM = new URL('../jvm/', ASSETS);
const CAP = 128 * 1024;
const BATCH = 8192;
const encoder = new TextEncoder();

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

function requestBytes(argv) {
  if (argv.length > 32767 || argv.some(s => s.includes('\0'))) {
    throw Error('Kotlin arguments contain NUL or exceed 32767 elements');
  }
  let size = 4;
  const fields = argv.map(s => {
    // Reject oversized arguments before allocating their potentially larger UTF-8 form.
    if (s.length > 1024 * 1024 - size - 4) throw Error('Kotlin arguments exceed 1 MiB');
    const bytes = encoder.encode(s);
    size += 4 + bytes.length;
    if (size > 1024 * 1024) throw Error('Kotlin arguments exceed 1 MiB');
    return bytes;
  });
  const result = new Uint8Array(size);
  const lengths = new DataView(result.buffer);
  lengths.setUint32(0, fields.length);
  let offset = 4;
  for (const field of fields) {
    lengths.setUint32(offset, field.length);
    result.set(field, offset + 4);
    offset += 4 + field.length;
  }
  return result;
}

async function asset(name) {
  const response = await fetch(new URL(name, ASSETS), { credentials: 'omit' });
  if (!response.ok) throw Error(`Cannot load ${name} (${response.status})`);
  return new Uint8Array(await response.arrayBuffer());
}

async function run({ language, code, input, options, programArguments }) {
  if (language !== 'kotlin') throw Error('Unsupported JVM runner');
  if (!self.crossOriginIsolated || typeof SharedArrayBuffer !== 'function') {
    throw Error('The experimental JavaBox JVM requires cross-origin isolation (COOP: same-origin and COEP: require-corp).');
  }
  if (options.length) throw Error('Kotlin browser mode supports script files only (no CLI options)');
  const config = requestBytes(programArguments);
  const [{ default: createJVM }, jar, bootstrap] = await Promise.all([
    import(new URL('javabox-direct.mjs', JVM)),
    (self.kotlinLegacy
      ? asset('jars.json').then(bytes => JSON.parse(new TextDecoder().decode(bytes)))
      : Promise.resolve(["kotlin-scripting-common.jar", "kotlin-runner.jar", "kotlin-scripting-compiler-impl.jar", "kotlin-scripting-jvm.jar", "kotlin-stdlib-jdk8.jar", "kotlin-script-runtime.jar", "kotlin-main-kts.jar", "kotlin-stdlib-jdk7.jar", "kotlin-stdlib.jar", "trove4j.jar", "kotlin-reflect.jar", "kotlin-compiler.jar", "kotlinx-coroutines-core-jvm.jar", "kotlin-daemon-client.jar", "annotations-13.0.jar", "kotlin-scripting-compiler.jar", "kotlin-daemon.jar"]))
      .then(names => Promise.all(names.map(async name => [name, await asset(name)]))),
    asset('CompileServer.class'),
  ]);
  const stdout = output('stdout');
  const stderr = output('stderr');
  let stdinOffset = 0;
  await createJVM({
    locateFile: name => new URL(name, JVM).href,
    onRuntimeInitialized() {
      const fs = this.FS;
      fs.mkdirTree('/ATO/context');
      fs.mkdirTree('/ATO/tmp');
      fs.mkdirTree('/opt/ato');
      fs.writeFile('/opt/ato/arguments', config);
      fs.writeFile('/ATO/input', input);
      fs.writeFile('/ATO/code', code);
      fs.mkdirTree('/usr/share/kotlin/lib');
      fs.symlink('/ATO/code', '/ATO/code.kts');
      for (const [name, buf] of jar) fs.writeFile('/usr/share/kotlin/lib/' + name, buf, {canOwn:true});
      // Replace the sibling profile's bootstrap in this private VM only.
      fs.writeFile('/opt/javabox/CompileServer.class', bootstrap, { canOwn: true });
      fs.chdir('/ATO/context');
    },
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
