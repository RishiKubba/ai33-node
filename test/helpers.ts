import { Ai33 } from '../src/index.js';

export interface Call {
  url: URL;
  method: string;
  headers: Record<string, string>;
  body: unknown;
}

type Reply = { status?: number; body?: unknown; headers?: Record<string, string> } | Error;

/** A fake fetch that answers from a queue and records every request. */
export function fakeFetch(replies: Reply[]) {
  const calls: Call[] = [];
  const fetchImpl = (async (input: URL | string, init: RequestInit = {}) => {
    calls.push({
      url: new URL(String(input)),
      method: init.method ?? 'GET',
      headers: init.headers as Record<string, string>,
      body: init.body,
    });
    const reply = replies.shift();
    if (!reply) throw new Error('fakeFetch: no reply left');
    if (reply instanceof Error) throw reply;
    return new Response(reply.body === undefined ? '' : JSON.stringify(reply.body), {
      status: reply.status ?? 200,
      headers: reply.headers,
    });
  }) as typeof fetch;
  return { fetchImpl, calls };
}

export function client(replies: Reply[]) {
  const { fetchImpl, calls } = fakeFetch(replies);
  const ai33 = new Ai33({ apiKey: 'test-key', fetch: fetchImpl, retry: { jitterMs: 0, maxDelayMs: 5 } });
  return { ai33, calls };
}

export const fast = { pollIntervalMs: 1 };
