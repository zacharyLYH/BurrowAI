import { useCallback, useEffect, useRef, useState } from "react";
import {
  DEFAULT_VIEWPORT,
  type Burrow,
  type Coords,
  type Event,
  type Node as BurrowNode,
  type Origin,
  type Preset,
  type Size,
  type Viewport,
} from "@burrowai/types";
import { apiFetch, apiJson, errorText } from "./api";
import { liveContent } from "./live-content";
import { ask as askApi, attach as attachApi, cancel } from "./stream";

// A run outlives its HTTP stream, so a dropped connection is a reconnect, not a
// failure. Give the network these chances before surfacing an error.
const RECONNECT_DELAYS_MS = [500, 1000, 2000, 4000, 8000, 15_000];

// Returns whether any attempt was made, so the caller can say "Connection lost"
// instead of blaming the original stream error.
async function reconnectStream(
  cardId: string,
  signal: AbortSignal,
  hasSettled: () => boolean,
  onEvent: (event: Event) => void,
): Promise<boolean> {
  let attempted = false;
  for (const delayMs of RECONNECT_DELAYS_MS) {
    if (hasSettled() || signal.aborted) break;
    attempted = true;
    liveContent.progress(cardId, "Reconnecting…");
    await new Promise((resolve) => setTimeout(resolve, delayMs));
    if (hasSettled() || signal.aborted) break;
    try {
      await attachApi(cardId, signal, onEvent);
    } catch {
      // Still down; the loop decides when to give up.
    }
  }
  return attempted;
}

export function useBurrow(
  burrowId: string,
  initialFocusId?: string | null,
  onError?: (message: string) => void,
  onRootTitle?: (burrowId: string, title: string) => void,
) {
  const [nodes, setNodes] = useState<BurrowNode[]>([]);
  const [viewport, setViewport] = useState<Viewport>(DEFAULT_VIEWPORT);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  // The card this client just created; the canvas centers one target, whether
  // it is the first card of a new burrow or a later branch.
  const [focusId, setFocusId] = useState<string | null>(initialFocusId ?? null);
  const clearFocus = useCallback(() => setFocusId(null), []);

  const streamControllers = useRef(new Map<string, AbortController>());
  const cameraSaveTimer = useRef<number | undefined>(undefined);
  const pendingCamera = useRef<Viewport | null>(null);

  const patchCard = (id: string, cardPatch: Partial<BurrowNode>) =>
    setNodes((current) =>
      current.map((card) => (card.id === id ? { ...card, ...cardPatch } : card)),
    );

  const upsertCard = (incomingCard: BurrowNode) =>
    setNodes((current) =>
      current.some((card) => card.id === incomingCard.id)
        ? current.map((card) => (card.id === incomingCard.id ? incomingCard : card))
        : [...current, incomingCard],
    );

  const applyStreamEvent = (id: string, streamEvent: Event) => {
    switch (streamEvent.type) {
      // The server sends the row it wrote, so placement and defaults live once.
      case "node.pending":
        upsertCard(streamEvent.node);
        break;
      case "node.meta":
        patchCard(id, {
          title: streamEvent.title,
          sources: streamEvent.sources,
          followups: streamEvent.followups,
          attachments: streamEvent.attachments,
        });
        // The server renamed the burrow when the root's title streamed in.
        if (streamEvent.burrowTitle) onRootTitle?.(burrowId, streamEvent.burrowTitle);
        break;
      case "node.progress":
        liveContent.progress(id, streamEvent.line);
        break;
      case "node.token":
        liveContent.token(id, streamEvent.text);
        break;
      case "node.gap.token":
        liveContent.gap(id, streamEvent.text);
        break;
      case "node.done":
      case "node.error":
        liveContent.reset(id);
        setNodes((current) =>
          current.map((card) => (card.id === id ? streamEvent.node : card)),
        );
        break;
    }
  };

  // A card that exists shows its own error; a start that never made one has no
  // card, so the caller's toast is the only place left.
  const failCard = (id: string | null, streamError: string) =>
    id
      ? patchCard(id, { status: "failed", error: streamError })
      : onError?.(`Could not start this answer (${streamError})`);

  // Optimistic or fire-and-forget writes still surface transport and status
  // failures; otherwise the local change looks saved forever.
  const writeOrReport = async (request: Promise<Response>, failureMessage: string) => {
    try {
      const response = await request;
      if (!response.ok) onError?.(failureMessage);
      return response;
    } catch {
      onError?.(failureMessage);
      return null;
    }
  };

  // One owner for a node's controller. The first settled event wins; a stream
  // that ends without one reattaches to the server-side run before it fails.
  const trackStream = (
    currentNodeId: () => string | null,
    startStream: (signal: AbortSignal, onEvent: (event: Event) => void) => Promise<void>,
  ) => {
    const streamController = new AbortController();
    const { signal } = streamController;
    let hasSettled = false;

    const applyEvent = (streamEvent: Event) => {
      if (streamEvent.type === "node.done" || streamEvent.type === "node.error")
        hasSettled = true;
      applyStreamEvent(currentNodeId() ?? streamEvent.nodeId, streamEvent);
    };

    void (async () => {
      let streamCause: unknown;
      try {
        await startStream(signal, applyEvent);
      } catch (cause) {
        streamCause = cause;
      }
      const cardId = currentNodeId();
      const reconnectAttempted = cardId
        ? await reconnectStream(cardId, signal, () => hasSettled, applyEvent)
        : false;
      if (!hasSettled && !signal.aborted) {
        failCard(
          currentNodeId(),
          reconnectAttempted ? "Connection lost" : errorText(streamCause),
        );
      }
    })().finally(() => {
      const activeCardId = currentNodeId();
      if (activeCardId && streamControllers.current.get(activeCardId) === streamController)
        streamControllers.current.delete(activeCardId);
    });
    return streamController;
  };

  const ask = (parentId: string | null, origin: Origin, prediction?: string, files?: File[]) => {
    let createdCardId: string | null = null;
    const streamController = trackStream(
      () => createdCardId,
      (signal, onEvent) =>
        askApi(
          {
            parentId,
            origin: { ...origin, question: origin.question.trim() },
            burrowId,
            prediction,
            files,
          },
          signal,
          (streamEvent) => {
            // The first event is the stored row: adopt its id, then follow it.
            if (!createdCardId) {
              createdCardId = streamEvent.nodeId;
              setFocusId(createdCardId);
              streamControllers.current.set(createdCardId, streamController);
            }
            onEvent(streamEvent);
          },
        ),
    );
  };

  const followUp = (
    id: string,
    preset?: Preset,
    text?: string,
    prediction?: string,
    files?: File[],
  ) => {
    if (!text?.trim() && !preset) return;
    ask(id, { question: text ?? "", preset }, prediction, files);
  };

  // Retrying reuses the row; the run's pending event restores its empty state.
  const retry = (id: string) => {
    const retriedCard = nodes.find((card) => card.id === id);
    if (!retriedCard) return;
    liveContent.reset(id);
    streamControllers.current.set(
      id,
      trackStream(() => id, (signal, onEvent) =>
        askApi(
          {
            parentId: retriedCard.parentId,
            origin: retriedCard.origin,
            nodeId: id,
            prediction: retriedCard.prediction,
          },
          signal,
          onEvent,
        ),
      ),
    );
  };

  const stop = (id: string) =>
    void writeOrReport(cancel(id), "Could not stop this answer.");

  // Rename is optimistic; a rejected write falls back to the stored title.
  const rename = async (id: string, renamedTitle: string) => {
    const storedTitle = nodes.find((card) => card.id === id)?.title;
    patchCard(id, { title: renamedTitle });
    const renameResponse = await writeOrReport(
      apiJson(`/nodes/${id}`, "PATCH", { title: renamedTitle }),
      "Could not rename the card.",
    );
    if (!renameResponse?.ok && storedTitle) patchCard(id, { title: storedTitle });
  };

  const remove = async (id: string) => {
    const deleteResponse = await writeOrReport(
      apiJson(`/nodes/${id}`, "DELETE"),
      "Could not delete the card.",
    );
    if (!deleteResponse?.ok) return null;
    const { ids: deletedCardIds } = (await deleteResponse.json()) as { ids: string[] };
    for (const deletedCardId of deletedCardIds) {
      streamControllers.current.get(deletedCardId)?.abort();
      streamControllers.current.delete(deletedCardId);
      liveContent.reset(deletedCardId);
    }
    setNodes((current) => current.filter((card) => !deletedCardIds.includes(card.id)));
    return deletedCardIds;
  };

  const loadBurrow = useCallback(async () => {
    setLoading(true);
    setLoadError("");
    try {
      const burrowResponse = await apiFetch(`/api/burrows/${burrowId}`);
      if (!burrowResponse.ok) throw new Error(`HTTP ${burrowResponse.status}`);
      const burrowPayload = (await burrowResponse.json()) as {
        burrow: Burrow;
        nodes: BurrowNode[];
      };
      setViewport(burrowPayload.burrow.viewport);
      setNodes(burrowPayload.nodes);
    } catch (loadCause) {
      setLoadError(errorText(loadCause));
    } finally {
      setLoading(false);
    }
  }, [burrowId]);

  const restore = async (id: string) => {
    const restoreResponse = await writeOrReport(
      apiJson(`/nodes/${id}/restore`, "POST"),
      "Could not restore the card.",
    );
    if (restoreResponse?.ok) await loadBurrow();
  };

  // Layout writes are invisible when they fail; report once instead.
  const persistLayout = (path: string, layoutBody: unknown) =>
    void writeOrReport(apiJson(path, "PATCH", layoutBody), "Could not save the layout.");

  // Drag stop writes one position; the server is the only source of layout.
  const moveNode = (id: string, position: Coords) => {
    patchCard(id, { position });
    persistLayout(`/nodes/${id}`, { position });
  };

  // Resize end writes the box and the anchor, so edge/corner drags survive a reload.
  const resizeNode = (id: string, size: Size, position: Coords) => {
    patchCard(id, { size, position });
    persistLayout(`/nodes/${id}`, { size, position });
  };

  // Pinning is optimistic; a rejected write flips it back.
  const togglePin = (id: string) => {
    const storedPinned = nodes.find((card) => card.id === id)?.pinned ?? false;
    patchCard(id, { pinned: !storedPinned });
    void writeOrReport(
      apiJson(`/nodes/${id}`, "PATCH", { pinned: !storedPinned }),
      "Could not update the pin.",
    ).then((pinResponse) => {
      if (!pinResponse?.ok) patchCard(id, { pinned: storedPinned });
    });
  };

  // One shared camera per burrow, so pan and zoom survive a reload.
  // onMove keeps the latest camera without re-rendering the workspace; if the
  // user leaves before onMoveEnd, the unmount flush still has the last frame.
  const trackViewport = (nextCamera: Viewport) => {
    pendingCamera.current = nextCamera;
  };

  const saveViewport = (nextCamera: Viewport) => {
    setViewport(nextCamera);
    pendingCamera.current = nextCamera;
    window.clearTimeout(cameraSaveTimer.current);
    cameraSaveTimer.current = window.setTimeout(() => {
      const lastCamera = pendingCamera.current;
      if (!lastCamera) return;
      pendingCamera.current = null;
      persistLayout(`/burrows/${burrowId}`, { viewport: lastCamera });
    }, 300);
  };

  useEffect(() => {
    void loadBurrow();
  }, [loadBurrow]);

  // Reattach to anything still running: after a refresh, or when a backgrounded
  // tab or dropped network comes back and the stream may have died with it.
  useEffect(() => {
    const reattach = () => {
      if (document.visibilityState === "hidden") return;
      for (const card of nodes) {
        if (card.status !== "pending" || streamControllers.current.has(card.id)) continue;
        streamControllers.current.set(
          card.id,
          trackStream(() => card.id, (signal, onEvent) => attachApi(card.id, signal, onEvent)),
        );
      }
    };
    reattach();
    document.addEventListener("visibilitychange", reattach);
    window.addEventListener("online", reattach);
    return () => {
      document.removeEventListener("visibilitychange", reattach);
      window.removeEventListener("online", reattach);
    };
  }, [nodes]);

  useEffect(() => {
    const activeStreamControllers = streamControllers.current;
    return () => {
      activeStreamControllers.forEach((streamController) => streamController.abort());
      window.clearTimeout(cameraSaveTimer.current);
      // Leaving before the debounce must not lose the last pan.
      const lastCamera = pendingCamera.current;
      pendingCamera.current = null;
      if (lastCamera) {
        void writeOrReport(
          apiJson(`/burrows/${burrowId}`, "PATCH", { viewport: lastCamera }),
          "Could not save the layout.",
        );
      }
      liveContent.clear();
    };
  }, [burrowId]);

  return {
    viewport,
    nodes,
    focusId,
    clearFocus,
    loading,
    loadError,
    reload: loadBurrow,
    ask,
    followUp,
    retry,
    stop,
    rename,
    remove,
    restore,
    moveNode,
    resizeNode,
    togglePin,
    trackViewport,
    saveViewport,
  };
}
