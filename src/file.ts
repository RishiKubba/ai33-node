import { readFile } from 'node:fs/promises';
import { basename, extname } from 'node:path';
import type { Ai33File } from './types.js';

const TYPES: Record<string, string> = {
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.opus': 'audio/opus',
  '.webm': 'audio/webm',
  '.flac': 'audio/flac',
  '.aac': 'audio/aac',
  '.aiff': 'audio/aiff',
};

/** Read a file from disk so it can be uploaded (voice clone, speech to text, dubbing...). */
export async function fileFromPath(path: string): Promise<Ai33File> {
  const data = await readFile(path);
  return {
    data: new Uint8Array(data.buffer, data.byteOffset, data.byteLength),
    filename: basename(path),
    contentType: TYPES[extname(path).toLowerCase()] ?? 'application/octet-stream',
  };
}
