import { createServer } from "node:http";
import { TTS_PORT, wavBytes, type SpeechRequest } from "./mock-tts.ts";

const requests: SpeechRequest[] = [];
const failed = new Set<string>();
const WAV = wavBytes();

// A local stand-in for localhost-ai: one WAV per turn, with markers that fail
// once or always so retry behavior is exercised end to end.
createServer((request, response) => {
  if (request.url === "/health") {
    response.writeHead(200).end("ok");
    return;
  }
  if (request.url === "/requests") {
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify(requests));
    return;
  }
  if (request.url === "/reset" && request.method === "POST") {
    requests.length = 0;
    failed.clear();
    response.writeHead(204).end();
    return;
  }
  if (request.method !== "POST" || request.url !== "/v1/audio/speech") {
    response.writeHead(404).end();
    return;
  }

  let body = "";
  request.on("data", (chunk) => (body += chunk));
  request.on("end", () => {
    const speech = JSON.parse(body) as SpeechRequest;
    requests.push(speech);
    if (speech.input.includes("zzttsalwaysfail")) {
      response.writeHead(400, { "content-type": "application/json" });
      response.end(JSON.stringify({ error: "voice not found" }));
      return;
    }
    if (speech.input.includes("zzttsfail") && !failed.has(speech.input)) {
      failed.add(speech.input);
      response.writeHead(500, { "content-type": "application/json" });
      response.end(JSON.stringify({ error: "temporary speech failure" }));
      return;
    }
    response.writeHead(200, { "content-type": "audio/wav", "content-length": String(WAV.length) });
    response.end(WAV);
  });
}).listen(TTS_PORT, "127.0.0.1");

console.log(`mock tts ${TTS_PORT}`);
