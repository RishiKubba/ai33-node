/** Status of an asynchronous ai33.pro task. */
export type TaskStatus = 'doing' | 'done' | 'error' | (string & {});

/** A task as returned by `GET /v1/task/{id}`. */
export interface Ai33Task<M = Record<string, unknown>> {
  id: string;
  created_at?: string;
  status: TaskStatus;
  error_message: string | null;
  credit_cost?: number;
  progress?: number;
  type?: string;
  metadata?: M;
  /** Some task types (voice isolate) put the result URL at the top level. */
  output_uri?: string;
  text?: string;
  text_length?: number;
  text_truncated?: boolean;
  [key: string]: unknown;
}

/**
 * Audio or another file to upload. A Blob or File is sent as it is; raw bytes
 * need a file name so ai33.pro can tell the format.
 */
export type Ai33File =
  | Blob
  | { data: Blob | ArrayBuffer | Uint8Array; filename: string; contentType?: string };

export type VoiceProvider = 'elevenlabs' | 'minimax' | 'clone' | 'edge' | 'kokoro' | 'vbee' | 'fishaudio';

export interface Voice {
  /** Already prefixed (for example `edge_vi-VN-HoaiMyNeural`): pass it to TTS as it is. */
  voice_id: string;
  name: string;
  language?: string;
  gender?: string;
  tags?: string[];
  preview_url?: string;
  [key: string]: unknown;
}

export interface Pagination {
  page: number;
  page_size: number;
  total: number;
  has_more: boolean;
}

export interface VoiceList {
  data: Voice[];
  pagination: Pagination;
  format_version?: string;
}

export interface ListVoicesParams {
  provider: VoiceProvider;
  search?: string;
  page?: number;
  /** 1 to 100, default 30. */
  pageSize?: number;
  language?: string;
  locale?: string;
  gender?: string;
  age?: string;
  accent?: string;
  category?: string;
  useCase?: string;
  descriptive?: string;
  /** Comma separated tags. */
  tags?: string;
  /** fishaudio only. */
  sort?: 'score' | 'task_count' | 'created_at' | 'trending';
  /** vbee only. */
  voiceOwnership?: 'community' | 'vbee' | 'all';
}

/** Options every task-creating call accepts. */
export interface CreateOptions {
  /** ai33.pro POSTs the finished task to this URL. */
  receiveUrl?: string;
  signal?: AbortSignal;
}

/** Options for waiting on a task. */
export interface WaitOptions {
  /** Give up after this long. Default 120 000 ms for speech, longer for slow tasks. */
  waitTimeoutMs?: number;
  /** Pause between status checks once the first ones are done. */
  pollIntervalMs?: number;
  /** Wait this long before the first status check. `generate()` sets it; `tasks.wait()` checks at once by default. */
  firstCheckDelayMs?: number;
  /** Called after every status check that is not finished yet. */
  onProgress?: (task: Ai33Task) => void;
  signal?: AbortSignal;
}

export interface TextToSpeechParams extends CreateOptions {
  text: string;
  /** Prefixed voice id, such as `elevenlabs_...`, `minimax_...`, `edge_...`, `clone_...`. */
  voiceId: string;
  /** 0.5 to 1.5, default 1. */
  speed?: number;
  withTranscript?: boolean;
  fileName?: string;
  pronunciationDictionaryId?: number;
}

export interface DialogueSpeaker {
  voiceId: string;
  speed?: number;
}

export interface DialogueParams extends CreateOptions {
  /** Lines start with `A>`, `B>`, `C>`... matching `speakers` by position. */
  text: string;
  /** At least two. */
  speakers: DialogueSpeaker[];
  /** Pause between speakers in seconds, 0 to 5. */
  delay?: number;
  withTranscript?: boolean;
  fileName?: string;
  pronunciationDictionaryId?: number;
}

export interface SoundEffectParams extends CreateOptions {
  /** Up to 450 characters. */
  text: string;
  /** 0.5 to 30 seconds; leave out to let ai33.pro choose. */
  durationSeconds?: number;
  /** 0 to 1, default 0.3. */
  promptInfluence?: number;
  loop?: boolean;
  modelId?: 'eleven_text_to_sound_v2' | 'eleven_text_to_sound_v3' | (string & {});
}

export interface SpeechToTextParams extends CreateOptions {
  file: Ai33File;
  tagAudioEvents?: boolean;
}

export interface VoiceSettings {
  stability?: number;
  similarity_boost?: number;
  style?: number;
  use_speaker_boost?: boolean;
}

export interface VoiceChangerParams extends CreateOptions {
  file: Ai33File;
  voiceId: string;
  modelId?: string;
  voiceSettings?: VoiceSettings;
  removeBackgroundNoise?: boolean;
}

export interface VoiceIsolateParams extends CreateOptions {
  file: Ai33File;
}

export interface DubbingParams {
  /** mp3 or m4a. */
  file: Ai33File;
  targetLang: string;
  /** Default `auto`. */
  sourceLang?: string;
  /** 0 detects the number of speakers. */
  numSpeakers?: number;
  disableVoiceCloning?: boolean;
  /** Optional replacement voice for a second, voice-only output (adds 25% to the cost). */
  voiceId?: string;
  /** ai33.pro requires a webhook URL for dubbing. */
  receiveUrl: string;
  signal?: AbortSignal;
}

export type MusicParams =
  | ({ mode?: 'simple'; prompt: string; instrumental?: boolean } & CreateOptions)
  | ({ mode: 'custom'; title?: string; lyrics?: string; tags?: string; vocalGender?: 'f' | 'm' } & CreateOptions);

export interface DictionaryRule {
  from: string;
  to: string;
  /** `word` (default) matches whole words, `contains` matches anywhere. */
  matchType?: 'word' | 'contains';
  caseSensitive?: boolean;
}

export interface Dictionary {
  id: number;
  name: string;
  rules: DictionaryRule[];
  [key: string]: unknown;
}

export interface ListTasksParams {
  page?: number;
  limit?: number;
  type?: string;
}

/** Metadata of finished tasks, by type. */
export interface AudioMetadata {
  audio_url?: string;
  [key: string]: unknown;
}
export interface SoundEffectMetadata {
  output_uri?: string;
  duration_seconds?: number | null;
  [key: string]: unknown;
}
export interface SpeechToTextMetadata {
  json_url?: string;
  srt_url?: string;
  [key: string]: unknown;
}
export interface DubbingMetadata {
  audio_url?: string;
  srt_url?: string;
  replacement_audio_url?: string;
  replacement_status?: string;
  [key: string]: unknown;
}
export interface MusicMetadata {
  title?: string;
  audio_url?: string;
  all_audio_urls?: string[];
  image_url?: string;
  [key: string]: unknown;
}
