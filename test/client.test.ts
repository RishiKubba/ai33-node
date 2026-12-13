import { describe, expect, it } from 'vitest';
import { Ai33, Ai33Error, Ai33TaskError, Ai33TimeoutError } from '../src/index.js';
import { client, fakeFetch } from './helpers.js';

const created = { body: { success: true, task_id: 'task-1', ec_remain_credits: '9500' } };
const doing = { body: { id: 'task-1', status: 'doing', error_message: null, progress: 40 } };
const done = (metadata: Record<string, unknown>) => ({
  body: { id: 'task-1', status: 'done', error_message: null, credit_cost: 11, metadata },
});

describe('client setup', () => {
  it('needs an API key', () => {
    const old = process.env.AI33_API_KEY;
    delete process.env.AI33_API_KEY;
    expect(() => new Ai33({ fetch: fakeFetch([]).fetchImpl })).toThrow(/API key/);
    process.env.AI33_API_KEY = old;
  });

  it('reads the key from AI33_API_KEY', async () => {
    process.env.AI33_API_KEY = 'from-env';
    const { fetchImpl, calls } = fakeFetch([{ body: { credits: 5 } }]);
    await new Ai33({ fetch: fetchImpl }).credits();
    expect(calls[0].headers['xi-api-key']).toBe('from-env');
    delete process.env.AI33_API_KEY;
  });
});

describe('textToSpeech', () => {
  it('sends the v3 form fields and the key header', async () => {
    const { ai33, calls } = client([created]);
    const result = await ai33.textToSpeech.create({
      text: 'Hello',
      voiceId: 'edge_en-US-AriaNeural',
      speed: 1.2,
      pronunciationDictionaryId: 7,
    });

    expect(result).toEqual({ taskId: 'task-1', remainingCredits: 9500 });
    const call = calls[0];
    expect(call.method).toBe('POST');
    expect(call.url.toString()).toBe('https://api.ai33.pro/v3/text-to-speech');
    expect(call.headers['xi-api-key']).toBe('test-key');
    const form = call.body as FormData;
    expect(form.get('text')).toBe('Hello');
    expect(form.get('voice_id')).toBe('edge_en-US-AriaNeural');
    expect(form.get('speed')).toBe('1.2');
    expect(form.get('pronunciation_dictionary_id')).toBe('7');
    expect(form.has('receive_url')).toBe(false);
  });

  it('generate waits for the task and returns the audio link', async () => {
    const { ai33, calls } = client([created, doing, doing, done({ audio_url: 'https://cdn/a.mp3' })]);
    const progress: number[] = [];
    const result = await ai33.textToSpeech.generate({
      text: 'Hi',
      voiceId: 'minimax_x',
      pollIntervalMs: 1,
      onProgress: (t) => progress.push(t.progress ?? 0),
    });

    expect(result.audioUrl).toBe('https://cdn/a.mp3');
    expect(result.creditCost).toBe(11);
    expect(progress).toEqual([40, 40]);
    expect(calls.slice(1).every((c) => c.url.pathname === '/v1/task/task-1')).toBe(true);
  }, 10_000);

  it('throws a clear error when no task id comes back', async () => {
    const { ai33 } = client([{ body: { success: true } }]);
    await expect(ai33.textToSpeech.create({ text: 'x', voiceId: 'y' })).rejects.toThrow(/task_id/);
  });
});

describe('errors and retries', () => {
  it('retries a 429 and then succeeds', async () => {
    const { ai33, calls } = client([
      { status: 429, body: { message: 'slow down' }, headers: { 'retry-after': '0' } },
      created,
    ]);
    const result = await ai33.textToSpeech.create({ text: 'x', voiceId: 'y' });
    expect(result.taskId).toBe('task-1');
    expect(calls).toHaveLength(2);
  });

  it('retries 503 server_busy', async () => {
    const { ai33, calls } = client([{ status: 503, body: { code: 'server_busy' } }, { body: { credits: 1 } }]);
    await ai33.credits();
    expect(calls).toHaveLength(2);
  });

  it('does not retry other errors and keeps the details', async () => {
    const { ai33, calls } = client([{ status: 400, body: { success: false, message: 'bad voice', code: 'invalid_voice' } }]);
    const err = await ai33.textToSpeech.create({ text: 'x', voiceId: 'y' }).catch((e) => e);
    expect(err).toBeInstanceOf(Ai33Error);
    expect(err.status).toBe(400);
    expect(err.code).toBe('invalid_voice');
    expect(err.message).toBe('bad voice');
    expect(calls).toHaveLength(1);
  });

  it('treats success:false with status 200 as an error', async () => {
    const { ai33 } = client([{ body: { success: false, message: 'Insufficient credits' } }]);
    await expect(ai33.credits()).rejects.toThrow('Insufficient credits');
  });

  it('stops after maxRetries', async () => {
    const busy = { status: 429, body: {}, headers: { 'retry-after': '0' } };
    const { ai33, calls } = client([busy, busy, busy, busy]);
    await expect(ai33.credits()).rejects.toMatchObject({ status: 429 });
    expect(calls).toHaveLength(4);
  });

  it('wraps network failures', async () => {
    const { ai33 } = client([new TypeError('fetch failed')]);
    await expect(ai33.credits()).rejects.toMatchObject({ name: 'Ai33Error', code: 'network_error' });
  });
});

describe('tasks.wait', () => {
  it('keeps polling through a busy answer', async () => {
    const { ai33, calls } = client([
      { status: 429, body: {}, headers: { 'retry-after': '0' } },
      done({ audio_url: 'u' }),
    ]);
    const task = await ai33.tasks.wait('task-1', { pollIntervalMs: 1 });
    expect(task.status).toBe('done');
    expect(calls).toHaveLength(2);
  }, 10_000);

  it('throws Ai33TaskError when the task fails', async () => {
    const { ai33 } = client([{ body: { id: 'task-1', status: 'error', error_message: 'voice not found' } }]);
    const err = await ai33.tasks.wait('task-1').catch((e) => e);
    expect(err).toBeInstanceOf(Ai33TaskError);
    expect(err.message).toBe('voice not found');
    expect(err.task.id).toBe('task-1');
  });

  it('throws Ai33TimeoutError when it takes too long', async () => {
    const { ai33 } = client(Array.from({ length: 20 }, () => doing));
    await expect(ai33.tasks.wait('task-1', { waitTimeoutMs: 50, pollIntervalMs: 1 })).rejects.toBeInstanceOf(Ai33TimeoutError);
  }, 10_000);

  it('stops when the signal aborts', async () => {
    const { ai33 } = client(Array.from({ length: 20 }, () => doing));
    const controller = new AbortController();
    setTimeout(() => controller.abort(new Error('stopped')), 20);
    await expect(ai33.tasks.wait('task-1', { signal: controller.signal, pollIntervalMs: 5 })).rejects.toThrow('stopped');
  }, 10_000);
});

describe('voices', () => {
  it('maps list parameters to the query string', async () => {
    const { ai33, calls } = client([{ body: { success: true, data: [], pagination: {} } }]);
    await ai33.voices.list({ provider: 'edge', language: 'Hindi', gender: 'Female', pageSize: 50, useCase: 'gaming' });
    const q = calls[0].url.searchParams;
    expect(calls[0].url.pathname).toBe('/v3/voices');
    expect(q.get('provider')).toBe('edge');
    expect(q.get('language')).toBe('Hindi');
    expect(q.get('page_size')).toBe('50');
    expect(q.get('use_case')).toBe('gaming');
    expect(q.has('search')).toBe(false);
  });

  it('clone returns the id with the clone_ prefix for speech', async () => {
    const { ai33, calls } = client([{ body: { success: true, data: { voice_id: '123' } } }]);
    const result = await ai33.voices.clone({ name: 'Me', file: { data: new Uint8Array([1, 2, 3]), filename: 'me.mp3' } });
    expect(result).toEqual({ voiceId: '123', ttsVoiceId: 'clone_123' });
    const form = calls[0].body as FormData;
    expect(form.get('voice_name')).toBe('Me');
    expect((form.get('audio_file') as File).name).toBe('me.mp3');
  });

  it('deleteClone strips the clone_ prefix', async () => {
    const { ai33, calls } = client([{ body: { success: true } }]);
    await ai33.voices.deleteClone('clone_123');
    expect(calls[0].method).toBe('DELETE');
    expect(calls[0].url.pathname).toBe('/v3/text-to-speech/voice-clone/123');
  });
});

describe('other features', () => {
  it('dialogue sends speakers as JSON and needs two of them', async () => {
    const { ai33, calls } = client([created]);
    await ai33.dialogue.create({ text: 'A> Hi\nB> Hello', speakers: [{ voiceId: 'a', speed: 1 }, { voiceId: 'b' }], delay: 0.4 });
    const form = calls[0].body as FormData;
    expect(JSON.parse(String(form.get('speakers')))).toEqual([{ voice_id: 'a', speed: 1 }, { voice_id: 'b' }]);
    expect(form.get('delay')).toBe('0.4');
    await expect(ai33.dialogue.create({ text: 'A> Hi', speakers: [{ voiceId: 'a' }] })).rejects.toThrow(/two speakers/);
  });

  it('sound effects send JSON and return output_uri', async () => {
    const { ai33, calls } = client([created, done({ output_uri: 'https://cdn/s.mp3' })]);
    const result = await ai33.soundEffects.generate({ text: 'thunder', durationSeconds: 5, pollIntervalMs: 1 });
    expect(JSON.parse(String(calls[0].body))).toMatchObject({ text: 'thunder', duration_seconds: 5 });
    expect(calls[0].headers['content-type']).toBe('application/json');
    expect(result.audioUrl).toBe('https://cdn/s.mp3');
  }, 10_000);

  it('dictionaries create and preview', async () => {
    const { ai33, calls } = client([
      { body: { success: true, dictionary: { id: 1, name: 'Names', rules: [] } } },
      { body: { success: true, input: 'AI', output: 'A I' } },
    ]);
    const dict = await ai33.dictionaries.create({ name: 'Names', rules: [{ from: 'AI', to: 'A I' }] });
    expect(dict.id).toBe(1);
    const preview = await ai33.dictionaries.preview({ text: 'AI', rules: [{ from: 'AI', to: 'A I' }] });
    expect(preview.output).toBe('A I');
    expect(calls[1].url.pathname).toBe('/v3/dictionaries/preview');
  });

  it('music builds simple and custom requests', async () => {
    const { ai33, calls } = client([created, created]);
    await ai33.music.create({ prompt: 'lofi beat', instrumental: true });
    await ai33.music.create({ mode: 'custom', title: 'T', tags: 'pop' });
    expect(JSON.parse(String(calls[0].body))).toMatchObject({ create_mode: 'simple', gpt_description_prompt: 'lofi beat', make_instrumental: true });
    expect(JSON.parse(String(calls[1].body))).toMatchObject({ create_mode: 'custom', title: 'T', tags: 'pop' });
    expect(calls[0].url.pathname).toBe('/v1s/task/music-generation');
    await expect(ai33.music.create({ mode: 'custom', title: 'only title' })).rejects.toThrow(/lyrics or tags/);
  });

  it('dubbing sends the file and defaults', async () => {
    const { ai33, calls } = client([created]);
    await ai33.dubbing.create({
      file: new Blob([new Uint8Array([1])], { type: 'audio/mpeg' }),
      targetLang: 'hi',
      receiveUrl: 'https://example.com/hook',
    });
    const form = calls[0].body as FormData;
    expect(form.get('target_lang')).toBe('hi');
    expect(form.get('source_lang')).toBe('auto');
    expect(form.get('num_speakers')).toBe('0');
    expect(form.get('file')).toBeInstanceOf(Blob);
  });

  it('tasks.delete posts the ids', async () => {
    const { ai33, calls } = client([{ body: { success: true } }]);
    await ai33.tasks.delete(['a', 'b']);
    expect(JSON.parse(String(calls[0].body))).toEqual({ task_ids: ['a', 'b'] });
  });
});

describe('real-world ai33.pro behaviour', () => {
  const t = (status: string, extra: Record<string, unknown> = {}) => ({
    body: { id: 'task-1', status, error_message: null, ...extra },
  });

  it('keeps polling through 5xx answers ("task polling temporarily busy")', async () => {
    const { ai33, calls } = client([
      { status: 500, body: { message: 'Task polling temporarily busy' } },
      { status: 502, body: '<html>Bad gateway</html>' },
      t('done', { metadata: { audio_url: 'u' } }),
    ]);
    const task = await ai33.tasks.wait('task-1', { pollIntervalMs: 1 });
    expect(task.status).toBe('done');
    expect(calls).toHaveLength(3);
  }, 15_000);

  it('keeps polling through a dropped connection', async () => {
    const { ai33 } = client([new TypeError('fetch failed'), t('done')]);
    await expect(ai33.tasks.wait('task-1', { pollIntervalMs: 1 })).resolves.toMatchObject({ status: 'done' });
  }, 10_000);

  it('still fails at once on a 4xx while polling', async () => {
    const { ai33, calls } = client([{ status: 404, body: { message: 'Task not found' } }]);
    await expect(ai33.tasks.wait('task-1')).rejects.toMatchObject({ status: 404 });
    expect(calls).toHaveLength(1);
  });

  it('gives the last failed check as the cause of a timeout', async () => {
    const { ai33 } = client(Array.from({ length: 10 }, () => ({ status: 503, body: { code: 'server_busy' } })));
    const err = await ai33.tasks.wait('task-1', { waitTimeoutMs: 1500 }).catch((e) => e);
    expect(err).toBeInstanceOf(Ai33TimeoutError);
    expect(err.cause).toBeInstanceOf(Ai33Error);
  }, 10_000);

  it('reads tasks wrapped in data', async () => {
    const { ai33 } = client([
      { body: { success: true, data: { id: 'task-1', status: 'done', error_message: null, metadata: { audio_url: 'w' } } } },
      { body: { success: true, data: { id: 'task-1', status: 'doing', error_message: null } } },
    ]);
    const task = await ai33.tasks.wait('task-1');
    expect(task.metadata).toEqual({ audio_url: 'w' });
    expect((await ai33.tasks.get('task-1')).status).toBe('doing');
  });

  it('reads a task_id wrapped in data', async () => {
    const { ai33 } = client([{ body: { success: true, data: { task_id: 'inner-1' } } }]);
    await expect(ai33.textToSpeech.create({ text: 'x', voiceId: 'y' })).resolves.toMatchObject({ taskId: 'inner-1' });
  });

  it('treats failed and cancelled as task failures', async () => {
    for (const status of ['failed', 'cancelled']) {
      const { ai33 } = client([t(status)]);
      await expect(ai33.tasks.wait('task-1')).rejects.toBeInstanceOf(Ai33TaskError);
    }
  });

  it('shortens a huge error page', async () => {
    const { ai33 } = client([{ status: 400, body: { message: 'x'.repeat(5000) } }]);
    const err = await ai33.credits().catch((e) => e);
    expect(err.message.length).toBeLessThanOrEqual(301);
  });

  it('times out a request that hangs', async () => {
    const hanging = ((_: unknown, init: RequestInit) =>
      new Promise((_, reject) => init.signal!.addEventListener('abort', () => reject(init.signal!.reason)))) as typeof fetch;
    const ai33 = new Ai33({ apiKey: 'k', fetch: hanging, timeoutMs: 30 });
    await expect(ai33.credits()).rejects.toMatchObject({ name: 'Ai33Error', code: 'timeout' });
  });

  it('stops retrying when the caller aborts', async () => {
    const busy = { status: 429, body: {}, headers: { 'retry-after': '5' } };
    const { fetchImpl } = fakeFetch([busy, busy, busy, busy]);
    const ai33 = new Ai33({ apiKey: 'k', fetch: fetchImpl, retry: { maxDelayMs: 5000, jitterMs: 0 } });
    const controller = new AbortController();
    setTimeout(() => controller.abort(new Error('cancelled by user')), 30);
    await expect(ai33.credits({ signal: controller.signal })).rejects.toThrow('cancelled by user');
  });

  it('download does nothing when already aborted', async () => {
    const { ai33, calls } = client([]);
    const controller = new AbortController();
    controller.abort(new Error('nope'));
    await expect(ai33.download('https://cdn/a.mp3', { signal: controller.signal })).rejects.toThrow('nope');
    expect(calls).toHaveLength(0);
  });

  it('download returns the bytes and fails on a bad status', async () => {
    const { ai33 } = client([{ body: 'abc' }, { status: 404 }]);
    const bytes = await ai33.download('https://cdn/a.mp3');
    expect(new TextDecoder().decode(bytes)).toBe('"abc"');
    await expect(ai33.download('https://cdn/b.mp3')).rejects.toMatchObject({ status: 404 });
  });
});

describe('result links', () => {
  it('sound effects use metadata.audio_url (what the live API sends)', async () => {
    const { ai33 } = client([
      { body: { success: true, task_id: 'task-1' } },
      { body: { id: 'task-1', status: 'done', error_message: null, metadata: { audio_url: 'https://cdn/sfx.mp3' } } },
    ]);
    const result = await ai33.soundEffects.generate({ text: 'click', durationSeconds: 1, firstCheckDelayMs: 0 });
    expect(result.audioUrl).toBe('https://cdn/sfx.mp3');
  });

  it('voice isolate finds output_uri at the top level', async () => {
    const { ai33 } = client([
      { body: { success: true, task_id: 'task-1' } },
      { body: { id: 'task-1', status: 'done', error_message: null, output_uri: 'https://cdn/iso.mp3' } },
    ]);
    const result = await ai33.voiceIsolate.generate({ file: new Blob([new Uint8Array([1])]), firstCheckDelayMs: 0 });
    expect(result.audioUrl).toBe('https://cdn/iso.mp3');
  });

  it('download wraps a network failure', async () => {
    const { ai33 } = client([new TypeError('fetch failed')]);
    await expect(ai33.download('https://cdn/a.mp3')).rejects.toMatchObject({ name: 'Ai33Error', code: 'network_error' });
  });
});
