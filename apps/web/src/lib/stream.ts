import { readEventStream, type Event, type Origin } from "@burrowai/types";
import { apiFetch, serverErrorMessage } from "./api";

type AskRequest = {
  nodeId?: string;
  parentId: string | null;
  burrowId?: string;
  origin: Origin;
  prediction?: string;
  files?: File[];
};

async function requireEventStream(
  streamResponse: Response,
  onEvent: (event: Event) => void,
): Promise<void> {
  // A refused ask (a rejected upload, a stale parent) names its reason in the
  // body; reporting only the status would hide it.
  if (!streamResponse.ok) throw new Error(await serverErrorMessage(streamResponse));
  if (!streamResponse.body) throw new Error(`HTTP ${streamResponse.status}`);
  await readEventStream(streamResponse.body, onEvent);
}

export async function ask(
  askRequest: AskRequest,
  signal: AbortSignal,
  onEvent: (event: Event) => void,
) {
  const { files, ...askPayload } = askRequest;
  // Uploads ride along the ask itself; a retry never re-sends them.
  const attachmentsForm = files?.length ? new FormData() : null;
  if (attachmentsForm) {
    attachmentsForm.append("payload", JSON.stringify(askPayload));
    for (const attachedFile of files ?? [])
      attachmentsForm.append("files", attachedFile, attachedFile.name);
  }
  const askResponse = await apiFetch("/api/ask", {
    method: "POST",
    headers: attachmentsForm ? undefined : { "content-type": "application/json" },
    body: attachmentsForm ?? JSON.stringify(askPayload),
    signal,
  });
  await requireEventStream(askResponse, onEvent);
}

export async function attach(nodeId: string, signal: AbortSignal, onEvent: (event: Event) => void) {
  const attachResponse = await apiFetch(`/api/nodes/${nodeId}/stream`, { signal });
  await requireEventStream(attachResponse, onEvent);
}

export function cancel(nodeId: string) {
  return apiFetch(`/api/nodes/${nodeId}/cancel`, { method: "POST" });
}
