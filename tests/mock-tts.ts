export const TTS_PORT = 9321;
export const MOCK_TTS_ORIGIN = `http://127.0.0.1:${TTS_PORT}`;
export const MOCK_TTS_URL = `${MOCK_TTS_ORIGIN}/v1`;
export const MOCK_TTS_KEY = "tts-test-key";

export type SpeechRequest = { voice: string; input: string; model: string; response_format: string };

// Requests are the assertion surface for retry tests; the server owns the log.
export const ttsRequests = async () =>
  (await (await fetch(`${MOCK_TTS_ORIGIN}/requests`)).json()) as SpeechRequest[];

export const resetTts = () => fetch(`${MOCK_TTS_ORIGIN}/reset`, { method: "POST" });

// A real 24 kHz mono WAV: silent, short, and accepted by ffmpeg as-is.
export function wavBytes(seconds = 0.25) {
  const rate = 24_000;
  const samples = Math.round(rate * seconds);
  const bytes = Buffer.alloc(44 + samples * 2);
  bytes.write("RIFF", 0);
  bytes.writeUInt32LE(36 + samples * 2, 4);
  bytes.write("WAVE", 8);
  bytes.write("fmt ", 12);
  bytes.writeUInt32LE(16, 16);
  bytes.writeUInt16LE(1, 20);
  bytes.writeUInt16LE(1, 22);
  bytes.writeUInt32LE(rate, 24);
  bytes.writeUInt32LE(rate * 2, 28);
  bytes.writeUInt16LE(2, 32);
  bytes.writeUInt16LE(16, 34);
  bytes.write("data", 36);
  bytes.writeUInt32LE(samples * 2, 40);
  return bytes;
}
