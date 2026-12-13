# ai33-node

Unofficial Node.js and TypeScript client for the [ai33.pro](https://ai33.pro) API.

Text to speech, multi-speaker dialogue, voice library, voice cloning, pronunciation dictionaries, sound effects, speech to text, voice changer, voice isolation, dubbing and music, with the parts that are easy to get wrong already handled:

- **Waiting for tasks.** Every ai33.pro job is asynchronous. `generate()` creates the task, polls it and hands back the finished file's URL.
- **Rate limits.** `429` and `503 server_busy` answers are retried with `Retry-After` and backoff. While polling, a busy answer just means "ask again shortly", and several waits slow down together when the request allowance runs low.
- **Real answers, not just the docs.** Polling survives ai33.pro's occasional 5xx answers ("task polling temporarily busy") and dropped connections, reads tasks whether or not they are wrapped in `data`, and finds the result link wherever a task type puts it.
- **Clear errors.** `Ai33Error` (HTTP or `success: false`), `Ai33TaskError` (the task failed) and `Ai33TimeoutError` (it took too long).
- **No dependencies.** Uses the built-in `fetch`, `FormData` and `Blob` of Node 18+. ESM and CommonJS, with types.

> This package is not made by or affiliated with ai33.pro. You need your own ai33.pro API key.

## Install

```bash
npm install ai33-node
```

## Quick start

```ts
import { Ai33 } from 'ai33-node';

const ai33 = new Ai33({ apiKey: process.env.AI33_API_KEY });

const { audioUrl, creditCost } = await ai33.textToSpeech.generate({
  text: 'Hello from ai33-node!',
  voiceId: 'edge_en-US-AriaNeural',
});

console.log(audioUrl, creditCost);
```

The key can also come from the `AI33_API_KEY` environment variable: `new Ai33()`.

CommonJS works too:

```js
const { Ai33 } = require('ai33-node');
```

## Create now, wait later

Each feature has `create()` (start the task, get its id) and `generate()` (start it and wait for the result).

```ts
const { taskId } = await ai33.textToSpeech.create({ text: 'Long chapter...', voiceId });

// later, or in another process
const task = await ai33.tasks.wait(taskId, {
  waitTimeoutMs: 5 * 60_000,
  onProgress: (t) => console.log(`${t.progress ?? 0}%`),
});
console.log(task.metadata?.audio_url);
```

Or skip polling and let ai33.pro call you: pass `receiveUrl` to any `create()`.

## Features

### Text to speech

```ts
await ai33.textToSpeech.generate({
  text: 'Welcome back!',
  voiceId: 'elevenlabs_21m00Tcm4TlvDq8ikWAM', // any prefixed id from voices.list()
  speed: 1.1,                                // 0.5 to 1.5
  pronunciationDictionaryId: 12,             // optional
});
```

### Voices

```ts
const { data, pagination } = await ai33.voices.list({
  provider: 'edge', // elevenlabs, minimax, clone, edge, kokoro, vbee, fishaudio
  language: 'Hindi',
  gender: 'Female',
  pageSize: 50,
});
// data[0].voice_id is ready to use in textToSpeech
```

### Voice cloning

```ts
import { Ai33, fileFromPath } from 'ai33-node';

const { ttsVoiceId } = await ai33.voices.clone({
  name: 'My voice',
  file: await fileFromPath('./sample.mp3'), // max 10 MB
});

await ai33.textToSpeech.generate({ text: 'This is me.', voiceId: ttsVoiceId });
await ai33.voices.deleteClone(ttsVoiceId);
```

Only clone voices you have the right to use.

### Dialogue

```ts
await ai33.dialogue.generate({
  text: 'A> Did you hear that?\nB> It came from the attic.',
  speakers: [{ voiceId: 'minimax_male-qn-qingse' }, { voiceId: 'edge_en-US-AriaNeural', speed: 1.1 }],
  delay: 0.4,
});
```

### Pronunciation dictionaries

```ts
const dict = await ai33.dictionaries.create({
  name: 'Gamer tags',
  rules: [{ from: 'xX_Ninja_Xx', to: 'Ninja', matchType: 'contains' }],
});
const preview = await ai33.dictionaries.preview({ text: 'gg xX_Ninja_Xx', rules: dict.rules });
```

Also `list()`, `get(id)`, `update(id, ...)` and `delete(id)`.

### Sound effects

```ts
const { audioUrl } = await ai33.soundEffects.generate({
  text: 'Thunder rolling with heavy rain',
  durationSeconds: 5,
  modelId: 'eleven_text_to_sound_v3',
});
```

### Speech to text

```ts
const { jsonUrl, srtUrl } = await ai33.speechToText.generate({
  file: await fileFromPath('./meeting.m4a'),
  tagAudioEvents: true,
});
```

### Voice changer and voice isolation

```ts
await ai33.voiceChanger.generate({
  file: await fileFromPath('./line.mp3'),
  voiceId: '21m00Tcm4TlvDq8ikWAM',
  removeBackgroundNoise: true,
});

await ai33.voiceIsolate.generate({ file: await fileFromPath('./noisy.mp3') });
```

### Dubbing

```ts
const { audioUrl, srtUrl } = await ai33.dubbing.generate({
  file: await fileFromPath('./clip.mp3'), // mp3 or m4a
  targetLang: 'hi',
  receiveUrl: 'https://example.com/ai33-hook', // ai33.pro requires one for dubbing
});
```

### Music

```ts
await ai33.music.generate({ prompt: 'Lo-fi beat for studying', instrumental: true });
await ai33.music.generate({ mode: 'custom', title: 'Night Drive', lyrics: '[Verse 1]\n...', tags: 'synthwave' });
```

### Account and tasks

```ts
await ai33.credits();
await ai33.tasks.get(taskId);
await ai33.tasks.list({ type: 'tts', limit: 20 });
await ai33.tasks.fullText(taskId); // task details cut text at 1,000 characters
await ai33.tasks.delete([taskId]);

const bytes = await ai33.download(audioUrl); // Uint8Array
```

## Files

Anything that uploads audio accepts a `Blob`/`File`, or `{ data, filename }` with a `Uint8Array`, `ArrayBuffer` or `Blob`. `fileFromPath(path)` reads a file from disk for you.

## Errors

```ts
import { Ai33Error, Ai33TaskError, Ai33TimeoutError } from 'ai33-node';

try {
  await ai33.textToSpeech.generate({ text, voiceId });
} catch (err) {
  if (err instanceof Ai33TaskError) console.error('Task failed:', err.message, err.task.id);
  else if (err instanceof Ai33TimeoutError) console.error('Still running:', err.taskId);
  else if (err instanceof Ai33Error) console.error(err.status, err.code, err.message);
  else throw err;
}
```

`Ai33Error.isBusy` is true for `429` and `503 server_busy`.

## Options

```ts
new Ai33({
  apiKey: '...',                  // or AI33_API_KEY
  baseUrl: 'https://api.ai33.pro',
  timeoutMs: 30_000,              // per HTTP request
  retry: { maxRetries: 3, maxDelayMs: 10_000, jitterMs: 250 },
  fetch: customFetch,             // optional
});
```

Every call accepts an `AbortSignal` as `signal`. `generate()` and `tasks.wait()` also take `waitTimeoutMs`, `pollIntervalMs` and `onProgress`.

## Development

```bash
npm install
npm run typecheck
npm test
npm run build
```

Issues and pull requests are welcome.

## License

[MIT](./LICENSE) © Rishi Kubba
