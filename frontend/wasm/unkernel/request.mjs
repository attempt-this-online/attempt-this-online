// Private candidate: normalize only arguments that the SDK can transport exactly.
export const requestLimit = 64 * 1024;
export const outputLimit = 128 * 1024;
const encode = new TextEncoder();
const decode = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

function argv(array, name, budget) {
  if (!Array.isArray(array) || array.length > budget.left) throw Error(`Invalid ${name}`);
  return array.map(value => {
    let text;
    if (typeof value === 'string') {
      if (value.length >= budget.left || !value.isWellFormed()) throw Error(`Unsupported or oversized ${name} argument`);
      text = value;
    } else if (value instanceof Uint8Array) {
      if (value.length >= budget.left) throw Error('Request exceeds 64 KiB');
      try { text = decode.decode(value); }
      catch { throw Error(`Non-UTF-8 ${name} bytes require the original native yargs launcher`); }
    } else throw Error(`Invalid ${name} argument`);
    if (text.includes('\0')) throw Error('Arguments cannot contain NUL bytes');
    const bytes = encode.encode(text);
    budget.left -= bytes.length + 1;
    if (budget.left < 0) throw Error('Request exceeds 64 KiB');
    return { text, bytes };
  });
}
function frame(args) {
  const file = new Uint8Array(args.reduce((n, arg) => n + arg.bytes.length + 1, 0));
  let off = 0;
  for (const arg of args) { file.set(arg.bytes, off); off += arg.bytes.length + 1; }
  return file;
}

export function normalize(request) {
  if (!request || !['node', 'deno', 'sbcl', 'factor'].includes(request.language)) throw Error('Unsupported private Unkernel language');
  if (!(request.code instanceof Uint8Array) || !(request.input instanceof Uint8Array)) throw Error('Code and stdin must be bytes');
  if (request.custom_runner != null || request.recipe != null) throw Error('Custom runners and recipes are not supported');
  const timeout = request.timeout === undefined ? 60 : request.timeout;
  if (!Number.isInteger(timeout) || timeout < 1 || timeout > 60) throw Error('Timeout must be an integer from 1 to 60');
  const budget = { left: requestLimit - request.code.length - request.input.length };
  if (budget.left < 0) throw Error('Request exceeds 64 KiB');
  const opt = argv(request.options, 'option', budget);
  const args = argv(request.programArguments, 'program', budget);
  return {
    language: request.language, timeout, code: request.code, input: request.input,
    options: opt.map(arg => arg.text), programArguments: args.map(arg => arg.text),
    optionsFile: frame(opt), argumentsFile: frame(args),
  };
}

export async function forward(stream, type, emit) {
  const reader = stream.getReader();
  let remaining = outputLimit;
  let truncated = false;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) return truncated;
      const length = Math.min(remaining, value.length);
      truncated ||= length < value.length;
      if (length) {
        remaining -= length;
        emit(type, value.slice(0, length));
      }
    }
  } finally { reader.releaseLock(); }
}
