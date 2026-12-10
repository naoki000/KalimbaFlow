export interface DecodedAudio {
  wav: ArrayBuffer;
  sampleRate: number;
  channels: number;
  frames: number;
  /** Byte offset of the PCM data inside `wav`. */
  dataOffset: number;
}

/** Parses a canonical PCM16 WAV header (as written by vgmstream). */
export function parseWav(wav: ArrayBuffer): DecodedAudio {
  const dv = new DataView(wav);
  const tag = (o: number) => String.fromCharCode(dv.getUint8(o), dv.getUint8(o + 1), dv.getUint8(o + 2), dv.getUint8(o + 3));
  if (tag(0) !== 'RIFF' || tag(8) !== 'WAVE') throw new Error('Decoder returned invalid WAV');
  let o = 12;
  let channels = 0, sampleRate = 0, bits = 0;
  while (o + 8 <= wav.byteLength) {
    const id = tag(o);
    const size = dv.getUint32(o + 4, true);
    if (id === 'fmt ') {
      channels = dv.getUint16(o + 10, true);
      sampleRate = dv.getUint32(o + 12, true);
      bits = dv.getUint16(o + 22, true);
    } else if (id === 'data') {
      if (bits !== 16) throw new Error(`Unsupported WAV bit depth ${bits}`);
      const len = Math.min(size, wav.byteLength - o - 8);
      return { wav, sampleRate, channels, frames: Math.floor(len / (2 * channels)), dataOffset: o + 8 };
    }
    o += 8 + size + (size & 1);
  }
  throw new Error('WAV data chunk missing');
}

/** Pitch-shifts decoded song audio in a module worker (keeps the main thread responsive). */
export function shiftInWorker(audio: DecodedAudio, semitones: number): Promise<DecodedAudio> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./pitchShift.worker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = (ev: MessageEvent<{ audio?: DecodedAudio; error?: string }>) => {
      worker.terminate();
      if (ev.data.audio) resolve(ev.data.audio);
      else reject(new Error(ev.data.error ?? 'pitch shift failed'));
    };
    worker.onerror = (e) => {
      worker.terminate();
      reject(new Error(e.message));
    };
    // Copy: the original stays usable (e.g. switching back to the original key).
    const copy = audio.wav.slice(0);
    worker.postMessage({ audio: { ...audio, wav: copy }, semitones }, [copy]);
  });
}

/** Decodes WEM audio in a dedicated worker using vgmstream (WebAssembly). */
export function decodeWem(wem: Uint8Array, timeoutMs = 120_000): Promise<DecodedAudio> {
  return new Promise((resolve, reject) => {
    const url = new URL(`${import.meta.env.BASE_URL}wasm/vgmstream-worker.js`, location.href);
    const worker = new Worker(url);
    const timer = setTimeout(() => {
      worker.terminate();
      reject(new Error('Audio decoding timed out'));
    }, timeoutMs);
    worker.onmessage = (ev: MessageEvent<{ wav?: ArrayBuffer; error?: string; log?: string }>) => {
      clearTimeout(timer);
      worker.terminate();
      if (ev.data.wav) {
        try {
          resolve(parseWav(ev.data.wav));
        } catch (e) {
          reject(e);
        }
      } else reject(new Error(`${ev.data.error ?? 'decode failed'}\n${ev.data.log ?? ''}`.trim()));
    };
    worker.onerror = (e) => {
      clearTimeout(timer);
      worker.terminate();
      reject(new Error(`Decoder worker error: ${e.message}`));
    };
    const copy = wem.slice();
    worker.postMessage({ wem: copy.buffer }, [copy.buffer]);
  });
}
