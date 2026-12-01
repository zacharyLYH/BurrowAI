import { readEventStream } from "@burrowai/types";
import type { Event, Origin } from "@burrowai/types";
import { apiFetch } from "./api";

type AskInput = {
  nodeId?: string;
  parentId: string | null;
  burrowId?: string;
  origin: Origin;
  prediction?: string;
  files?: File[];
};

async function readEvents(
  response: Response,
  onEvent: (event: Event) => void,
): Promise<void> {
  if (!response.ok || !response.body) throw new Error(`HTTP ${response.status}`);
  await readEventStream(response.body, onEvent);
}

export async function ask(input: AskInput, signal: AbortSignal, onEvent: (event: Event) => void) {
  const { files, ...payload } = input;
  // Uploads ride along the ask itself; a retry never re-sends them.
  const form = files?.length ? new FormData() : null;
  if (form) {
    form.append("payload", JSON.stringify(payload));
    for (const file of files ?? []) form.append("files", file, file.name);
  }
  const response = await apiFetch("/api/ask", {
    method: "POST",
    headers: form ? undefined : { "content-type": "application/json" },
    body: form ?? JSON.stringify(payload),
    signal,
  });
  await readEvents(response, onEvent);
}

export async function attach(nodeId: string, signal: AbortSignal, onEvent: (event: Event) => void) {
  await readEvents(await apiFetch(`/api/nodes/${nodeId}/stream`, { signal }), onEvent);
}

export function cancel(nodeId: string) {
  return apiFetch(`/api/nodes/${nodeId}/cancel`, { method: "POST" });
}
