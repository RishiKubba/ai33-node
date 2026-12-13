// Run: AI33_API_KEY=your_key node examples/tts.mjs
import { writeFile } from 'node:fs/promises';
import { Ai33 } from 'ai33-node';

const ai33 = new Ai33();

const { audioUrl, creditCost } = await ai33.textToSpeech.generate({
  text: 'Hello! This audio was made with ai33-node.',
  voiceId: 'edge_en-US-AriaNeural',
  onProgress: (task) => console.log(`working... ${task.progress ?? 0}%`),
});

await writeFile('hello.mp3', await ai33.download(audioUrl));
console.log(`Saved hello.mp3 (${creditCost ?? '?'} credits)`);
