import { execFile } from "node:child_process";
import { mkdirSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import type { RecapSpeaker } from "@burrowai/types";
import { dataDir } from "./db.ts";
import { safeEndpoint, type ProviderConfig } from "./llm.ts";

const run = promisify(execFile);
const SAMPLE_RATE = 24_000;
const TTS_ATTEMPTS = 3;
const TTS_TIMEOUT_MS = 30_000;
const SILENCE_SECONDS = 0.2;

// The two fixed personas. Users choose the endpoint, never the voices.
const VOICES: Record<RecapSpeaker, string> = { mira: "af_heart", theo: "am_michael" };

// Absolute: the concat demuxer resolves relative entries from the list's own
// directory, and DATA_DIR may itself be relative.
const recapsDir = resolve(dataDir, "recaps");

const turnPath = (dir: string, index: number) => join(dir, `${String(index).padStart(3, "0")}.wav`);

// One WAV per turn. Retry only this turn: a bad clip must not cost the recap.
export async function synthesizeTurn(
  config: ProviderConfig,
  speaker: RecapSpeaker,
  text: string,
  signal?: AbortSignal,
  attempts = TTS_ATTEMPTS,
): Promise<Buffer> {
  const base = await safeEndpoint(config.baseUrl);
  // Older rows may store the full endpoint; never append the path twice.
  const baseHref = base.href.replace(/\/+$/, "");
  const target = new URL(
    base.pathname.replace(/\/+$/, "").endsWith("/audio/speech")
      ? baseHref
      : `${baseHref}/audio/speech`,
  );
  let lastError: unknown;
  for (let attempt = 0; attempt < attempts; attempt++) {
    try {
      const response = await fetch(target, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${config.apiKey}`,
        },
        body: JSON.stringify({
          model: config.model,
          input: text,
          voice: VOICES[speaker],
          response_format: "wav",
          speed: 1.0,
          stream: false,
        }),
        signal: signal
          ? AbortSignal.any([signal, AbortSignal.timeout(TTS_TIMEOUT_MS)])
          : AbortSignal.timeout(TTS_TIMEOUT_MS),
      });
      if (!response.ok) throw new Error(`Speech failed with HTTP ${response.status}`);
      const bytes = Buffer.from(await response.arrayBuffer());
      if (bytes.length < 44) throw new Error("Speech returned empty audio");
      return bytes;
    } catch (error) {
      lastError = error;
      if (signal?.aborted) throw error;
    }
  }
  throw new Error(
    `Speech failed after ${attempts} ${attempts === 1 ? "try" : "tries"}: ${
      lastError instanceof Error ? lastError.message : String(lastError)
    }`,
  );
}

export async function verifySpeech(config: ProviderConfig) {
  await synthesizeTurn(config, "mira", "Ready.", undefined, 1);
}

// Concat list entries need one path per line, quoted for the ffmpeg parser.
const concatLine = (path: string) => `file '${path.replace(/'/g, "'\\''")}'`;

const writeSilenceTrack = async (dir: string): Promise<string> => {
  const silencePath = join(dir, "silence.wav");
  await run("ffmpeg", [
    "-y",
    "-f",
    "lavfi",
    "-i",
    `anullsrc=r=${SAMPLE_RATE}:cl=mono`,
    "-t",
    String(SILENCE_SECONDS),
    "-c:a",
    "pcm_s16le",
    silencePath,
  ]);
  return silencePath;
};

// One turn file per line, with silence between turns and at both ends.
const writeTurnTracks = (dir: string, turns: Buffer[], silencePath: string): string => {
  turns.forEach((bytes, index) => writeFileSync(turnPath(dir, index), bytes));
  const list = [
    silencePath,
    ...turns.flatMap((_, index) => [turnPath(dir, index), silencePath]),
  ].map(concatLine);
  const concatPath = join(dir, "concat.txt");
  writeFileSync(concatPath, list.join("\n"));
  return concatPath;
};

const concatWavs = async (concatPath: string, assembledPath: string) => {
  await run("ffmpeg", [
    "-y",
    "-f",
    "concat",
    "-safe",
    "0",
    "-i",
    concatPath,
    "-ar",
    String(SAMPLE_RATE),
    "-ac",
    "1",
    "-c:a",
    "pcm_s16le",
    assembledPath,
  ]);
  return assembledPath;
};

const encodeMp3 = async (inputPath: string, partPath: string) => {
  await run("ffmpeg", [
    "-y",
    "-i",
    inputPath,
    "-c:a",
    "libmp3lame",
    "-b:a",
    "96k",
    "-ac",
    "1",
    "-ar",
    String(SAMPLE_RATE),
    // The `.part` suffix hides the format from ffmpeg; name it explicitly.
    "-f",
    "mp3",
    partPath,
  ]);
};

const probeDuration = async (path: string) => {
  const probe = await run("ffprobe", [
    "-v",
    "error",
    "-f",
    "mp3",
    "-show_entries",
    "format=duration",
    "-of",
    "default=nw=1:nk=1",
    path,
  ]);
  return Number(probe.stdout.trim());
};

// Sequential turns, one gap between each, head and tail padding, then one MP3.
// The final rename is the commit point: a `.part` file is never playable.
export async function assembleRecap(
  recapId: string,
  turns: Buffer[],
): Promise<{ audioPath: string; durationSec: number }> {
  const dir = join(recapsDir, `.tmp-${recapId}`);
  const partPath = join(recapsDir, `${recapId}.mp3.part`);
  const audioPath = join(recapsDir, `${recapId}.mp3`);
  mkdirSync(recapsDir, { recursive: true });
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });

  try {
    const silencePath = await writeSilenceTrack(dir);
    const concatPath = writeTurnTracks(dir, turns, silencePath);
    const assembledPath = await concatWavs(concatPath, join(dir, "assembled.wav"));
    await encodeMp3(assembledPath, partPath);
    const durationSec = await probeDuration(partPath);
    renameSync(partPath, audioPath);
    return { audioPath, durationSec };
  } catch (error) {
    rmSync(partPath, { force: true });
    throw error;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// A failed, cancelled or deleted recap leaves no audio behind.
export function removeRecapAudio(recapId: string) {
  rmSync(join(recapsDir, `${recapId}.mp3`), { force: true });
  rmSync(join(recapsDir, `${recapId}.mp3.part`), { force: true });
  rmSync(join(recapsDir, `.tmp-${recapId}`), { recursive: true, force: true });
}

// Boot sweep: temp files are never playable, and a final MP3 is only kept when
// its recap row still exists. A killed process leaves temp files; a deleted row
// can leave its asset behind.
export function sweepRecapFiles(recapIds: ReadonlySet<string>) {
  let entries: string[] = [];
  try {
    entries = readdirSync(recapsDir);
  } catch {
    return;
  }
  for (const entry of entries) {
    if (entry.startsWith(".tmp-")) {
      rmSync(join(recapsDir, entry), { recursive: true, force: true });
    } else if (entry.endsWith(".part")) {
      rmSync(join(recapsDir, entry), { force: true });
    } else if (entry.endsWith(".mp3") && !recapIds.has(entry.slice(0, -4))) {
      rmSync(join(recapsDir, entry), { force: true });
    }
  }
}
