import { Ai33Error } from './errors.js';

export interface RetryOptions {
  /** Retries after a busy or rate-limited answer. Default 3. */
  maxRetries?: number;
  /** Longest single wait between retries, even if Retry-After asks for more. Default 10 000 ms. */
  maxDelayMs?: number;
  /** Random extra wait added to each retry. Default 250 ms. */
  jitterMs?: number;
}

export interface HttpConfig {
  apiKey: string;
  baseUrl: string;
  timeoutMs: number;
  retry: Required<RetryOptions>;
  fetch: typeof fetch;
}

/** The request allowance ai33.pro reports on every answer. */
export interface RateLimit {
  remaining: number;
  /** Requests regained per second. */
  limit: number;
  scope?: string;
}

export interface HttpResult<T> {
  body: T;
  rateLimit?: RateLimit;
}

export interface RequestOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'DELETE';
  query?: Record<string, string | number | boolean | undefined>;
  json?: unknown;
  form?: FormData;
  signal?: AbortSignal;
  /** Set false when the caller already loops (task polling). */
  retry?: boolean;
}

export const sleep = (ms: number, signal?: AbortSignal): Promise<void> =>
  new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal!.reason);
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });

/** One signal that aborts when the caller's does or when the timeout runs out. */
function withTimeout(timeoutMs: number, signal?: AbortSignal): { signal: AbortSignal; done: () => void } {
  const controller = new AbortController();
  const timer = setTimeout(
    () => controller.abort(new Ai33Error(`Request timed out after ${timeoutMs} ms`, { status: 0, code: 'timeout' })),
    timeoutMs,
  );
  const onAbort = () => controller.abort(signal!.reason);
  if (signal?.aborted) controller.abort(signal.reason);
  else signal?.addEventListener('abort', onAbort, { once: true });
  return {
    signal: controller.signal,
    done: () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    },
  };
}

async function parseBody(response: Response): Promise<any> {
  const text = await response.text();
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    return { message: text };
  }
}

function retryAfterMs(response: Response): number | undefined {
  // Retry-After can also be an HTTP date, which Number() turns into NaN.
  const seconds = Number(response.headers.get('retry-after') ?? NaN);
  return Number.isFinite(seconds) && seconds >= 0 ? seconds * 1000 : undefined;
}

function rateLimitOf(response: Response): RateLimit | undefined {
  const remaining = Number(response.headers.get('x-ratelimit-remaining') ?? NaN);
  const limit = Number(response.headers.get('x-ratelimit-limit') ?? NaN);
  if (!Number.isFinite(remaining) || !Number.isFinite(limit)) return undefined;
  return { remaining, limit, scope: response.headers.get('x-ratelimit-scope') ?? undefined };
}

const MAX_MESSAGE_LENGTH = 300;

function toError(response: Response, body: any): Ai33Error {
  const raw =
    (typeof body?.message === 'string' && body.message) ||
    (typeof body?.error === 'string' && body.error) ||
    (typeof body?.detail === 'string' && body.detail) ||
    `ai33.pro request failed with status ${response.status}`;
  // An HTML error page from a proxy would otherwise become a huge message.
  const message = raw.length > MAX_MESSAGE_LENGTH ? `${raw.slice(0, MAX_MESSAGE_LENGTH)}…` : raw;
  return new Ai33Error(message, {
    status: response.status,
    code: typeof body?.code === 'string' ? body.code : undefined,
    retryAfterMs: retryAfterMs(response),
    body,
  });
}

export async function request<T>(config: HttpConfig, path: string, options: RequestOptions = {}): Promise<HttpResult<T>> {
  const url = new URL(path.replace(/^\//, ''), config.baseUrl.endsWith('/') ? config.baseUrl : `${config.baseUrl}/`);
  for (const [key, value] of Object.entries(options.query ?? {})) {
    if (value !== undefined && value !== '') url.searchParams.set(key, String(value));
  }

  const headers: Record<string, string> = { 'xi-api-key': config.apiKey };
  let body: BodyInit | undefined;
  if (options.form) {
    body = options.form; // fetch sets the multipart boundary itself
  } else if (options.json !== undefined) {
    headers['content-type'] = 'application/json';
    body = JSON.stringify(options.json);
  }

  const maxRetries = options.retry === false ? 0 : config.retry.maxRetries;

  for (let attempt = 0; ; attempt++) {
    const timeout = withTimeout(config.timeoutMs, options.signal);
    let response: Response;
    let parsed: any;
    try {
      response = await config.fetch(url, { method: options.method ?? 'GET', headers, body, signal: timeout.signal });
      parsed = await parseBody(response);
    } catch (err) {
      if (err instanceof Ai33Error) throw err;
      if (timeout.signal.aborted && timeout.signal.reason instanceof Ai33Error) throw timeout.signal.reason;
      if (options.signal?.aborted) throw err;
      throw new Ai33Error(`Could not reach ai33.pro: ${(err as Error)?.message ?? err}`, {
        status: 0,
        code: 'network_error',
        cause: err,
      });
    } finally {
      timeout.done();
    }

    if (response.ok && parsed?.success !== false) {
      return { body: parsed as T, rateLimit: rateLimitOf(response) };
    }

    const error = toError(response, parsed);
    // A busy or rate-limited answer means the request was not processed, so
    // retrying is safe even for requests that create tasks.
    if (!error.isBusy || attempt >= maxRetries) throw error;

    const base = error.retryAfterMs ?? 2 ** attempt * 1000;
    const delay = Math.min(base, config.retry.maxDelayMs) + Math.random() * config.retry.jitterMs;
    await sleep(delay, options.signal);
  }
}
