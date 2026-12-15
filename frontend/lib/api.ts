import registry from './wasm-runtimes.generated.json';
import { startChapel, chapelAdmission } from '../wasm/chapel-private/host.mjs';

export { chapelAdmission };

const basePath = process.env.NEXT_PUBLIC_BASE_PATH || '';

interface Runtime {
  worker: string;
  options: boolean;
  recipe?: object;
  requiresIsolation?: boolean;
}

const runtimes: Readonly<Record<string, Runtime>> = registry;

export function runtimeFor(language: string): Runtime | undefined {
  return Object.prototype.hasOwnProperty.call(runtimes, language) ? runtimes[language] : undefined;
}

interface RunDone {
  stdout_truncated: boolean;
  stderr_truncated: boolean;
  status_type: 'exited' | 'stopped';
  status_value: number;
  timed_out: boolean;
  elapsedMs: number;
}

export type RunAPIResponse = { Done: RunDone } | { Stdout: Uint8Array } | { Stderr: Uint8Array };
type APIMessages = Promise<[RunAPIResponse, APIMessages | null]>;

interface RunRequest {
  language: string;
  input: Uint8Array;
  code: Uint8Array;
  options: string[];
  programArguments: string[];
  timeout: number;
}

export function runLocal(request: RunRequest, retryChapel = false): [() => void, APIMessages] {
  const runtime = runtimeFor(request.language);
  if (!runtime) throw new Error('No browser runtime for this language');
  if (runtime.requiresIsolation && !crossOriginIsolated) throw new Error('This runtime requires a cross-origin-isolated page');
  if (request.options.length && !runtime.options) throw new Error('Interpreter options are not supported yet');
  if ([...request.options, ...request.programArguments].some(arg => arg.includes('\0'))) throw new Error('Arguments cannot contain NUL bytes');
  const started = performance.now();
  const deadline = started + request.timeout * 1000;
  const chapel = request.language === 'chapel';
  if (chapel !== (runtime.worker === 'chapel-private')
    || (chapel && (!runtime.requiresIsolation || runtime.options || runtime.recipe))) {
    throw new Error('Invalid Chapel runtime registration');
  }
  let worker: Worker | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let settled = false;
  let resolve!: (value: [RunAPIResponse, APIMessages | null]) => void;
  const next = (): APIMessages => new Promise(ok => { resolve = ok; });
  const first = next();

  function finish(type: RunDone['status_type'], code: number, timedOut = false, truncation = [false, false]) {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    worker?.terminate();
    resolve([{ Done: {
      status_type: type,
      status_value: code,
      timed_out: timedOut,
      elapsedMs: performance.now() - started,
      stdout_truncated: truncation[0],
      stderr_truncated: truncation[1],
    } }, null]);
  }

  function emit(message: RunAPIResponse) {
    if (settled) return;
    const previous = resolve;
    previous([message, next()]);
  }

  function fail(message: string) {
    emit({ Stderr: new TextEncoder().encode(`${message}\n`) });
    finish('exited', 1);
  }

  function receive(data: any) {
    // A queued message can beat a delayed timer when the editor was busy.
    if (!chapel && performance.now() >= deadline) return finish('stopped', 0, true);
    switch (data.type) {
      case 'stdout': emit({ Stdout: data.bytes }); break;
      case 'stderr': emit({ Stderr: data.bytes }); break;
      case 'done': finish('exited', data.code, false, data.truncated); break;
      case 'error': fail(data.message); break;
      default: fail('Unexpected browser runtime response');
    }
  }

  if (chapel) {
    const stop = startChapel({
      request,
      base: new URL(`${basePath}/`, location.origin),
      deadline,
      retry: retryChapel,
      onMessage: receive,
      onError: fail,
      onTimeout: () => finish('stopped', 0, true),
      onStop: () => finish('stopped', 0),
    });
    return [stop, first];
  }

  worker = new Worker(`${basePath}/wasm/${runtime.worker}.js`);
  timer = setTimeout(() => finish('stopped', 0, true), Math.max(0, deadline - performance.now()));
  worker.onmessage = ({ data }) => receive(data);
  worker.onerror = event => { event.preventDefault(); fail(event.message || 'Could not load browser runtime'); };
  worker.onmessageerror = () => fail('Could not decode browser runtime response');
  try { worker.postMessage({ ...request, recipe: runtime.recipe }); } catch { fail('Could not send request to browser runtime'); }
  return [() => finish('stopped', 0), first];
}

export interface MetadataItem {
  name: string;
  image: string;
  version: string;
  se_class: string;
  sbcs: string;
  url: string;
  hello_world?: any;
}

export async function getMetadata() {
  const response = await fetch(`${basePath}/languages.json`);
  if (!response.ok) throw new Error(`Could not load language catalog (${response.status})`);
  return await response.json() as Record<string, MetadataItem>;
}
