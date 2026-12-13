// Run: AI33_API_KEY=your_key node examples/voices.mjs
import { Ai33 } from 'ai33-node';

const ai33 = new Ai33();

const { data, pagination } = await ai33.voices.list({ provider: 'edge', language: 'Hindi', pageSize: 10 });

for (const voice of data) {
  console.log(`${voice.voice_id}  ${voice.name}  ${voice.gender ?? ''}`);
}
console.log(`${pagination.total} voices in total`);
