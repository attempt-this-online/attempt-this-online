export const streamLimit = 128 * 1024;
const requestLimit = 64 * 1024;
const encode = new TextEncoder();

export function request(value) {
  if (!value || value.language !== 'dyalog_apl' || !(value.code instanceof Uint8Array) ||
      !(value.input instanceof Uint8Array) || value.recipe != null || value.custom_runner != null)
    throw Error('Invalid Dyalog request');
  if (!Number.isInteger(value.timeout) || value.timeout < 1 || value.timeout > 60)
    throw Error('Dyalog timeout must be 1–60 seconds');
  if (!Array.isArray(value.options) || value.options.length)
    throw Error('Dyalog interpreter options are not enabled');
  if (!Array.isArray(value.programArguments) || value.programArguments.length > 128)
    throw Error('Invalid Dyalog program arguments');
  let remaining = requestLimit - value.code.byteLength - value.input.byteLength;
  if (remaining < 0) throw Error('Dyalog request exceeds 64 KiB');
  const parts = [];
  let length = 0;
  for (const arg of value.programArguments) {
    if (typeof arg !== 'string' || arg.length >= remaining || arg.includes('\0') || !arg.isWellFormed())
      throw Error('Invalid or oversized Dyalog program argument');
    const bytes = encode.encode(arg);
    remaining -= bytes.byteLength + 1;
    if (remaining < 0) throw Error('Dyalog request exceeds 64 KiB');
    length += bytes.byteLength + 1;
    parts.push(bytes);
  }
  const args = new Uint8Array(length);
  let offset = 0;
  for (const bytes of parts) {
    args.set(bytes, offset);
    offset += bytes.byteLength + 1;
  }
  return {code:value.code, input:value.input, args};
}

export async function forward(stream, type, emit) {
  const reader = stream.getReader();
  let remaining = streamLimit;
  let truncated = false;
  try {
    for (;;) {
      const {value,done} = await reader.read();
      if (done) return truncated;
      const n = Math.min(value.byteLength, remaining);
      if (n) {
        remaining -= n;
        emit(type, value.slice(0, n));
      }
      truncated ||= n < value.byteLength;
    }
  } finally { reader.releaseLock(); }
}
