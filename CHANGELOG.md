# Changelog

## 0.1.0

First release.

- Text to speech, dialogue, voice library, voice cloning and pronunciation dictionaries (v3 API).
- Sound effects, speech to text, voice changer, voice isolation and dubbing.
- Music generation, simple and custom.
- Task helpers: get, wait, list, full text, delete; credits and file download.
- Polling keeps going through 5xx answers and dropped connections, and handles tasks wrapped in `data`.
- Checked against the live API: sound effects return `metadata.audio_url`, not `output_uri` as documented.
- Retries for `429` and `503 server_busy`, polling that tolerates busy answers and paces itself on the rate limit.
- `Ai33Error`, `Ai33TaskError` and `Ai33TimeoutError`.
