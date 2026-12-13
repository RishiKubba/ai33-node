import { Ai33Error, Ai33TaskError, Ai33TimeoutError } from './errors.js';
import { request, sleep, type HttpConfig, type RateLimit, type RequestOptions, type RetryOptions } from './http.js';
import type {
  Ai33File,
  Ai33Task,
  AudioMetadata,
  CreateOptions,
  DialogueParams,
  Dictionary,
  DictionaryRule,
  DubbingMetadata,
  DubbingParams,
  ListTasksParams,
  ListVoicesParams,
  MusicMetadata,
  MusicParams,
  SoundEffectMetadata,
  SoundEffectParams,
  SpeechToTextMetadata,
  SpeechToTextParams,
  TextToSpeechParams,
  VoiceChangerParams,
  VoiceIsolateParams,
  VoiceList,
  WaitOptions,
} from './types.js';

export interface Ai33Options {
  /** Defaults to the AI33_API_KEY environment variable. */
  apiKey?: string;
  /** Default `https://api.ai33.pro`. */
  baseUrl?: string;
  /** Timeout of a single HTTP request. Default 30 000 ms. */
  timeoutMs?: number;
  retry?: RetryOptions;
  /** A custom fetch, for tests or proxies. Defaults to the global fetch (Node 18+). */
  fetch?: typeof fetch;
}

/** What a create call returns: the task id to wait on. */
export interface CreatedTask {
  taskId: string;
  /** Credits left on the account, when ai33.pro reports it. */
  remainingCredits?: number;
}

/** What a generate call returns once the task is finished. */
export interface FinishedTask<M> {
  taskId: string;
  task: Ai33Task<M>;
  /** Credits the task cost, when reported. */
  creditCost?: number;
}

export interface FinishedAudio<M = AudioMetadata> extends FinishedTask<M> {
  audioUrl: string;
}

// A speech task is never ready in under about 4.5 s, so the first checks are
// spaced out; after that a short interval picks up the result quickly.
const FIRST_POLL_DELAYS_MS = [1000];
const FIRST_CHECK_MS = 1500;
const DEFAULT_POLL_INTERVAL_MS = 1000;
const SPEECH_POLL_INTERVAL_MS = 500;
const BUSY_POLL_DELAY_MS = 1000;
const MAX_PACED_DELAY_MS = 10_000;
const SPEECH_WAIT_MS = 120_000;
const LONG_WAIT_MS = 15 * 60_000;

function toBlob(file: Ai33File): { blob: Blob; filename?: string } {
  if (file instanceof Blob) {
    const name = (file as Blob & { name?: string }).name;
    return { blob: file, filename: name };
  }
  const data = file.data instanceof Blob ? file.data : new Blob([file.data as BlobPart], { type: file.contentType });
  return { blob: data, filename: file.filename };
}

function appendFile(form: FormData, field: string, file: Ai33File): void {
  const { blob, filename } = toBlob(file);
  form.append(field, blob, filename ?? 'audio.mp3');
}

function appendFields(form: FormData, fields: Record<string, string | number | boolean | undefined>): void {
  for (const [key, value] of Object.entries(fields)) {
    if (value !== undefined) form.append(key, String(value));
  }
}

/** Task answers sometimes come wrapped as `{ success, data: task }`. */
function unwrapTask<T>(body: any): T {
  const inner = body?.data;
  return (inner && typeof inner === 'object' && !Array.isArray(inner) && 'status' in inner && !('status' in body)
    ? inner
    : body) as T;
}

const FAILED_STATUSES = new Set(['error', 'failed', 'cancelled', 'canceled']);

function toCreated(body: any): CreatedTask {
  const taskId = body?.task_id ?? body?.data?.task_id;
  if (typeof taskId !== 'string' || !taskId) {
    throw new Ai33Error('ai33.pro did not return a task_id', { status: 200, body });
  }
  const remaining = Number(body?.ec_remain_credits);
  return { taskId, remainingCredits: Number.isFinite(remaining) ? remaining : undefined };
}

/**
 * The finished file's link. ai33.pro does not use one field name for every
 * task type (sound effects answer `audio_url` although the docs say
 * `output_uri`), so every known place is checked.
 */
function resultUrl(task: Ai33Task<any>): string {
  const meta = (task.metadata ?? {}) as Record<string, unknown>;
  for (const value of [meta.audio_url, meta.output_uri, task.output_uri, meta.url]) {
    if (typeof value === 'string' && value) return value;
  }
  throw new Ai33Error(`ai33.pro task ${task.id} finished without a file URL`, { status: 200, body: task });
}

/**
 * Client for the ai33.pro API.
 *
 * ```ts
 * const ai33 = new Ai33({ apiKey: process.env.AI33_API_KEY });
 * const { audioUrl } = await ai33.textToSpeech.generate({ text: 'Hello', voiceId: 'edge_en-US-AriaNeural' });
 * ```
 */
export class Ai33 {
  private readonly config: HttpConfig;

  readonly textToSpeech: TextToSpeech;
  readonly dialogue: Dialogue;
  readonly voices: Voices;
  readonly dictionaries: Dictionaries;
  readonly tasks: Tasks;
  readonly soundEffects: SoundEffects;
  readonly speechToText: SpeechToText;
  readonly voiceChanger: VoiceChanger;
  readonly voiceIsolate: VoiceIsolate;
  readonly dubbing: Dubbing;
  readonly music: Music;

  constructor(options: Ai33Options = {}) {
    const apiKey = options.apiKey ?? (typeof process !== 'undefined' ? process.env?.AI33_API_KEY : undefined);
    if (!apiKey) {
      throw new Error('ai33-node: no API key. Pass { apiKey } or set the AI33_API_KEY environment variable.');
    }
    const fetchImpl = options.fetch ?? globalThis.fetch;
    if (typeof fetchImpl !== 'function') {
      throw new Error('ai33-node: no fetch available. Use Node 18 or newer, or pass { fetch }.');
    }
    this.config = {
      apiKey,
      baseUrl: options.baseUrl ?? 'https://api.ai33.pro',
      timeoutMs: options.timeoutMs ?? 30_000,
      retry: { maxRetries: 3, maxDelayMs: 10_000, jitterMs: 250, ...options.retry },
      fetch: fetchImpl.bind(globalThis),
    };

    this.tasks = new Tasks(this);
    this.textToSpeech = new TextToSpeech(this);
    this.dialogue = new Dialogue(this);
    this.voices = new Voices(this);
    this.dictionaries = new Dictionaries(this);
    this.soundEffects = new SoundEffects(this);
    this.speechToText = new SpeechToText(this);
    this.voiceChanger = new VoiceChanger(this);
    this.voiceIsolate = new VoiceIsolate(this);
    this.dubbing = new Dubbing(this);
    this.music = new Music(this);
  }

  /** @internal */
  async _request<T>(path: string, options?: RequestOptions): Promise<T> {
    return (await request<T>(this.config, path, options)).body;
  }

  /** @internal */
  _requestWithLimit<T>(path: string, options?: RequestOptions): Promise<{ body: T; rateLimit?: RateLimit }> {
    return request<T>(this.config, path, options);
  }

  /** Credits left on the account. */
  async credits(options: { signal?: AbortSignal } = {}): Promise<Record<string, unknown>> {
    return this._request('/v1/credits', { signal: options.signal });
  }

  /** Download a finished file (audio, SRT, JSON) as bytes. */
  async download(url: string, options: { signal?: AbortSignal; timeoutMs?: number } = {}): Promise<Uint8Array> {
    options.signal?.throwIfAborted();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? 60_000);
    const onAbort = () => controller.abort();
    options.signal?.addEventListener('abort', onAbort, { once: true });
    try {
      let response: Response;
      try {
        response = await this.config.fetch(url, { signal: controller.signal });
      } catch (err) {
        if (options.signal?.aborted) throw options.signal.reason;
        throw new Ai33Error(
          controller.signal.aborted ? 'Download timed out' : `Could not download the file: ${(err as Error)?.message ?? err}`,
          { status: 0, code: controller.signal.aborted ? 'timeout' : 'network_error', cause: err },
        );
      }
      if (!response.ok) {
        throw new Ai33Error(`Download failed with status ${response.status}`, { status: response.status });
      }
      return new Uint8Array(await response.arrayBuffer());
    } finally {
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', onAbort);
    }
  }
}

abstract class Resource {
  constructor(protected readonly client: Ai33) {}
}

/** Generic task endpoints, used by every asynchronous feature. */
export class Tasks extends Resource {
  // Status checks currently running through this client. They share one
  // request allowance, so they slow down together when it runs low.
  private activeWaits = 0;

  async get<M = Record<string, unknown>>(taskId: string, options: { signal?: AbortSignal } = {}): Promise<Ai33Task<M>> {
    return unwrapTask(await this.client._request(`/v1/task/${encodeURIComponent(taskId)}`, { signal: options.signal }));
  }

  /** The full text of a task (task details cut the text at 1,000 characters). */
  fullText(taskId: string, options: { signal?: AbortSignal } = {}): Promise<{ id: string; text: string; text_length: number }> {
    return this.client._request(`/v1/task/${encodeURIComponent(taskId)}/full`, { signal: options.signal });
  }

  list(params: ListTasksParams = {}, options: { signal?: AbortSignal } = {}): Promise<Record<string, unknown>> {
    return this.client._request('/v1/tasks', {
      query: { page: params.page, limit: params.limit, type: params.type },
      signal: options.signal,
    });
  }

  delete(taskIds: string[], options: { signal?: AbortSignal } = {}): Promise<Record<string, unknown>> {
    return this.client._request('/v1/task/delete', { method: 'POST', json: { task_ids: taskIds }, signal: options.signal });
  }

  /**
   * Check a task until it is done. Throws `Ai33TaskError` if it fails and
   * `Ai33TimeoutError` if it takes longer than `waitTimeoutMs`.
   */
  async wait<M = Record<string, unknown>>(taskId: string, options: WaitOptions = {}): Promise<Ai33Task<M>> {
    const timeoutMs = options.waitTimeoutMs ?? SPEECH_WAIT_MS;
    const interval = options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
    const started = Date.now();
    const timeLeft = () => Math.max(0, timeoutMs - (Date.now() - started));
    let failedChecks = 0;
    let lastError: Ai33Error | undefined;
    this.activeWaits++;
    try {
      if (options.firstCheckDelayMs) await sleep(Math.min(options.firstCheckDelayMs, timeLeft()), options.signal);
      for (let attempt = 0; ; attempt++) {
        if (Date.now() - started > timeoutMs) {
          const error = new Ai33TimeoutError(taskId, timeoutMs);
          if (lastError) (error as Error).cause = lastError;
          throw error;
        }

        let task: Ai33Task<M>;
        let rateLimit: RateLimit | undefined;
        try {
          // No retry inside the request: this loop already retries.
          const answer = await this.client._requestWithLimit<unknown>(`/v1/task/${encodeURIComponent(taskId)}`, {
            signal: options.signal,
            retry: false,
          });
          task = unwrapTask<Ai33Task<M>>(answer.body);
          rateLimit = answer.rateLimit;
          failedChecks = 0;
        } catch (err) {
          // A busy, failing or unreachable status check says nothing about the
          // task, which keeps running on ai33.pro: ask again after a pause that
          // grows while the checks keep failing.
          if (!(err instanceof Ai33Error) || !err.isTransient) throw err;
          lastError = err;
          failedChecks++;
          const backoff = Math.min(BUSY_POLL_DELAY_MS * 2 ** Math.min(failedChecks - 1, 4), MAX_PACED_DELAY_MS);
          await sleep(Math.min(Math.max(err.retryAfterMs ?? 0, backoff), MAX_PACED_DELAY_MS, timeLeft() + 1), options.signal);
          continue;
        }

        if (task.status === 'done') return task;
        if (FAILED_STATUSES.has(String(task.status))) throw new Ai33TaskError(task as Ai33Task);
        options.onProgress?.(task as Ai33Task);

        let delay = FIRST_POLL_DELAYS_MS[attempt] ?? interval;
        // When the allowance no longer covers one more check for every task
        // being waited on, each wait takes its share of what refills.
        if (rateLimit && rateLimit.limit > 0 && rateLimit.remaining < this.activeWaits) {
          delay = Math.min(Math.max(delay, (this.activeWaits / rateLimit.limit) * 1000), MAX_PACED_DELAY_MS);
        }
        await sleep(Math.min(delay, Math.max(0, timeoutMs - (Date.now() - started)) + 1), options.signal);
      }
    } finally {
      this.activeWaits--;
    }
  }
}

export class TextToSpeech extends Resource {
  /** Start a speech task and return its id. */
  async create(params: TextToSpeechParams): Promise<CreatedTask> {
    const form = new FormData();
    appendFields(form, {
      text: params.text,
      voice_id: params.voiceId,
      speed: params.speed,
      with_transcript: params.withTranscript,
      file_name: params.fileName,
      receive_url: params.receiveUrl,
      pronunciation_dictionary_id: params.pronunciationDictionaryId,
    });
    return toCreated(await this.client._request('/v3/text-to-speech', { method: 'POST', form, signal: params.signal }));
  }

  /** Make speech and wait for it. Returns the link to the finished audio. */
  async generate(params: TextToSpeechParams & WaitOptions): Promise<FinishedAudio> {
    const { taskId } = await this.create(params);
    const task = await this.client.tasks.wait<AudioMetadata>(taskId, { firstCheckDelayMs: FIRST_CHECK_MS, pollIntervalMs: SPEECH_POLL_INTERVAL_MS, ...params });
    return { taskId, task, creditCost: task.credit_cost, audioUrl: resultUrl(task) };
  }
}

export class Dialogue extends Resource {
  async create(params: DialogueParams): Promise<CreatedTask> {
    if (params.speakers.length < 2) throw new Error('ai33-node: dialogue needs at least two speakers');
    const form = new FormData();
    appendFields(form, {
      text: params.text,
      speakers: JSON.stringify(params.speakers.map((s) => ({ voice_id: s.voiceId, ...(s.speed !== undefined && { speed: s.speed }) }))),
      delay: params.delay,
      with_transcript: params.withTranscript,
      file_name: params.fileName,
      receive_url: params.receiveUrl,
      pronunciation_dictionary_id: params.pronunciationDictionaryId,
    });
    return toCreated(await this.client._request('/v3/text-to-speech/dialogue', { method: 'POST', form, signal: params.signal }));
  }

  async generate(params: DialogueParams & WaitOptions): Promise<FinishedAudio> {
    const { taskId } = await this.create(params);
    const task = await this.client.tasks.wait<AudioMetadata>(taskId, { firstCheckDelayMs: FIRST_CHECK_MS, waitTimeoutMs: LONG_WAIT_MS, ...params });
    return { taskId, task, creditCost: task.credit_cost, audioUrl: resultUrl(task) };
  }
}

export class Voices extends Resource {
  /** Voices of one provider, already prefixed for use in speech. */
  list(params: ListVoicesParams, options: { signal?: AbortSignal } = {}): Promise<VoiceList> {
    return this.client._request('/v3/voices', {
      query: {
        provider: params.provider,
        search: params.search,
        page: params.page,
        page_size: params.pageSize,
        language: params.language,
        locale: params.locale,
        gender: params.gender,
        age: params.age,
        accent: params.accent,
        category: params.category,
        use_case: params.useCase,
        descriptive: params.descriptive,
        tags: params.tags,
        sort: params.sort,
        voice_ownership: params.voiceOwnership,
      },
      signal: options.signal,
    });
  }

  /**
   * Clone a voice from a sample (max 10 MB). `ttsVoiceId` is the id to use
   * in speech, with the `clone_` prefix already added.
   */
  async clone(params: { name: string; file: Ai33File; signal?: AbortSignal }): Promise<{ voiceId: string; ttsVoiceId: string }> {
    const form = new FormData();
    form.append('voice_name', params.name);
    appendFile(form, 'audio_file', params.file);
    const body = await this.client._request<any>('/v3/text-to-speech/voice-clone', { method: 'POST', form, signal: params.signal });
    const voiceId = String(body?.data?.voice_id ?? '');
    if (!voiceId) throw new Ai33Error('ai33.pro did not return a voice_id for the clone', { status: 200, body });
    return { voiceId, ttsVoiceId: `clone_${voiceId}` };
  }

  /** Delete a cloned voice. Accepts the id with or without the `clone_` prefix. */
  async deleteClone(voiceId: string, options: { signal?: AbortSignal } = {}): Promise<void> {
    const id = voiceId.replace(/^clone_/, '');
    await this.client._request(`/v3/text-to-speech/voice-clone/${encodeURIComponent(id)}`, { method: 'DELETE', signal: options.signal });
  }
}

export class Dictionaries extends Resource {
  async list(options: { signal?: AbortSignal } = {}): Promise<Dictionary[]> {
    const body = await this.client._request<any>('/v3/dictionaries', { signal: options.signal });
    return body?.dictionaries ?? body?.data ?? [];
  }

  async get(id: number, options: { signal?: AbortSignal } = {}): Promise<Dictionary> {
    const body = await this.client._request<any>(`/v3/dictionaries/${id}`, { signal: options.signal });
    return body?.dictionary ?? body;
  }

  async create(params: { name: string; rules: DictionaryRule[]; signal?: AbortSignal }): Promise<Dictionary> {
    const body = await this.client._request<any>('/v3/dictionaries', {
      method: 'POST',
      json: { name: params.name, rules: params.rules },
      signal: params.signal,
    });
    return body?.dictionary ?? body;
  }

  async update(id: number, params: { name?: string; rules?: DictionaryRule[]; signal?: AbortSignal }): Promise<Dictionary> {
    const body = await this.client._request<any>(`/v3/dictionaries/${id}`, {
      method: 'PUT',
      json: { name: params.name, rules: params.rules },
      signal: params.signal,
    });
    return body?.dictionary ?? body;
  }

  async delete(id: number, options: { signal?: AbortSignal } = {}): Promise<void> {
    await this.client._request(`/v3/dictionaries/${id}`, { method: 'DELETE', signal: options.signal });
  }

  /** See what the rules do to a text without making any audio. */
  async preview(params: { text: string; rules: DictionaryRule[]; signal?: AbortSignal }): Promise<{ input: string; output: string }> {
    return this.client._request('/v3/dictionaries/preview', {
      method: 'POST',
      json: { text: params.text, rules: params.rules },
      signal: params.signal,
    });
  }
}

export class SoundEffects extends Resource {
  async create(params: SoundEffectParams): Promise<CreatedTask> {
    return toCreated(
      await this.client._request('/v1/task/sound-effect', {
        method: 'POST',
        json: {
          text: params.text,
          duration_seconds: params.durationSeconds ?? null,
          prompt_influence: params.promptInfluence,
          loop: params.loop,
          model_id: params.modelId,
          receive_url: params.receiveUrl,
        },
        signal: params.signal,
      }),
    );
  }

  async generate(params: SoundEffectParams & WaitOptions): Promise<FinishedAudio<SoundEffectMetadata>> {
    const { taskId } = await this.create(params);
    const task = await this.client.tasks.wait<SoundEffectMetadata>(taskId, { firstCheckDelayMs: FIRST_CHECK_MS, ...params });
    return { taskId, task, creditCost: task.credit_cost, audioUrl: resultUrl(task) };
  }
}

export class SpeechToText extends Resource {
  async create(params: SpeechToTextParams): Promise<CreatedTask> {
    const form = new FormData();
    appendFile(form, 'file', params.file);
    appendFields(form, { tag_audio_events: params.tagAudioEvents, receive_url: params.receiveUrl });
    return toCreated(await this.client._request('/v1/task/speech-to-text', { method: 'POST', form, signal: params.signal }));
  }

  async generate(params: SpeechToTextParams & WaitOptions): Promise<FinishedTask<SpeechToTextMetadata> & { jsonUrl?: string; srtUrl?: string }> {
    const { taskId } = await this.create(params);
    const task = await this.client.tasks.wait<SpeechToTextMetadata>(taskId, { firstCheckDelayMs: FIRST_CHECK_MS, waitTimeoutMs: LONG_WAIT_MS, ...params });
    return { taskId, task, creditCost: task.credit_cost, jsonUrl: task.metadata?.json_url, srtUrl: task.metadata?.srt_url };
  }
}

export class VoiceChanger extends Resource {
  async create(params: VoiceChangerParams): Promise<CreatedTask> {
    const form = new FormData();
    appendFile(form, 'file', params.file);
    appendFields(form, {
      voice_id: params.voiceId,
      model_id: params.modelId,
      voice_settings: params.voiceSettings ? JSON.stringify(params.voiceSettings) : undefined,
      remove_background_noise: params.removeBackgroundNoise,
      receive_url: params.receiveUrl,
    });
    return toCreated(await this.client._request('/v1/task/voice-changer', { method: 'POST', form, signal: params.signal }));
  }

  async generate(params: VoiceChangerParams & WaitOptions): Promise<FinishedAudio> {
    const { taskId } = await this.create(params);
    const task = await this.client.tasks.wait<AudioMetadata>(taskId, { firstCheckDelayMs: FIRST_CHECK_MS, waitTimeoutMs: LONG_WAIT_MS, ...params });
    return { taskId, task, creditCost: task.credit_cost, audioUrl: resultUrl(task) };
  }
}

export class VoiceIsolate extends Resource {
  async create(params: VoiceIsolateParams): Promise<CreatedTask> {
    const form = new FormData();
    appendFile(form, 'file', params.file);
    appendFields(form, { receive_url: params.receiveUrl });
    return toCreated(await this.client._request('/v1/task/voice-isolate', { method: 'POST', form, signal: params.signal }));
  }

  async generate(params: VoiceIsolateParams & WaitOptions): Promise<FinishedAudio> {
    const { taskId } = await this.create(params);
    const task = await this.client.tasks.wait<AudioMetadata>(taskId, { firstCheckDelayMs: FIRST_CHECK_MS, waitTimeoutMs: LONG_WAIT_MS, ...params });
    return { taskId, task, creditCost: task.credit_cost, audioUrl: resultUrl(task) };
  }
}

export class Dubbing extends Resource {
  async create(params: DubbingParams): Promise<CreatedTask> {
    const form = new FormData();
    appendFile(form, 'file', params.file);
    appendFields(form, {
      target_lang: params.targetLang,
      source_lang: params.sourceLang ?? 'auto',
      num_speakers: params.numSpeakers ?? 0,
      disable_voice_cloning: params.disableVoiceCloning,
      voice_id: params.voiceId,
      receive_url: params.receiveUrl,
    });
    return toCreated(await this.client._request('/v1/task/dubbing', { method: 'POST', form, signal: params.signal }));
  }

  async generate(params: DubbingParams & WaitOptions): Promise<FinishedAudio<DubbingMetadata> & { srtUrl?: string; replacementAudioUrl?: string }> {
    const { taskId } = await this.create(params);
    const task = await this.client.tasks.wait<DubbingMetadata>(taskId, { firstCheckDelayMs: FIRST_CHECK_MS, waitTimeoutMs: LONG_WAIT_MS, pollIntervalMs: 5000, ...params });
    return {
      taskId,
      task,
      creditCost: task.credit_cost,
      audioUrl: resultUrl(task),
      srtUrl: task.metadata?.srt_url,
      replacementAudioUrl: task.metadata?.replacement_audio_url,
    };
  }
}

export class Music extends Resource {
  async create(params: MusicParams): Promise<CreatedTask> {
    const json =
      params.mode === 'custom'
        ? { create_mode: 'custom', title: params.title, lyrics: params.lyrics, tags: params.tags, vocal_gender: params.vocalGender }
        : { create_mode: 'simple', gpt_description_prompt: params.prompt, make_instrumental: params.instrumental };
    if (params.mode === 'custom' && !params.lyrics && !params.tags) {
      throw new Error('ai33-node: custom music needs lyrics or tags');
    }
    return toCreated(
      await this.client._request('/v1s/task/music-generation', {
        method: 'POST',
        json: { ...json, receive_url: params.receiveUrl },
        signal: params.signal,
      }),
    );
  }

  async generate(params: MusicParams & WaitOptions): Promise<FinishedAudio<MusicMetadata> & { audioUrls: string[] }> {
    const { taskId } = await this.create(params);
    const task = await this.client.tasks.wait<MusicMetadata>(taskId, { firstCheckDelayMs: FIRST_CHECK_MS, waitTimeoutMs: LONG_WAIT_MS, pollIntervalMs: 5000, ...params });
    const audioUrl = resultUrl(task);
    return { taskId, task, creditCost: task.credit_cost, audioUrl, audioUrls: task.metadata?.all_audio_urls ?? [audioUrl] };
  }
}

export type { CreateOptions };
