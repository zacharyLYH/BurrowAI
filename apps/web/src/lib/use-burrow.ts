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
import { apiFetch, apiJson } from "./api";
import { liveContent } from "./live-content";
import { ask as askApi, attach as attachApi, cancel } from "./stream";

const failureMessage = (cause: unknown) =>
  cause instanceof Error ? cause.message : "Failed";

export function useBurrow(
  burrowId: string,
  initialFocusId?: string | null,
  onError?: (message: string) => void,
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
          ctxTokens: streamEvent.ctxTokens,
        });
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

  // One owner for a node's controller: the first settled event wins, and a
  // stream that ends without one is a failure rather than a silent hang.
  const trackStream = (
    currentNodeId: () => string | null,
    startStream: (signal: AbortSignal, onEvent: (event: Event) => void) => Promise<void>,
  ) => {
    const streamController = new AbortController();
    let hasSettled = false;
    void startStream(streamController.signal, (streamEvent) => {
      if (streamEvent.type === "node.done" || streamEvent.type === "node.error")
        hasSettled = true;
      applyStreamEvent(currentNodeId() ?? streamEvent.nodeId, streamEvent);
    })
      .then(() => {
        if (!hasSettled) failCard(currentNodeId(), "Stream ended");
      })
      .catch((streamCause) => {
        if (!streamController.signal.aborted) failCard(currentNodeId(), failureMessage(streamCause));
      })
      .finally(() => {
        const activeCardId = currentNodeId();
        if (
          activeCardId &&
          streamControllers.current.get(activeCardId) === streamController
        )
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

  const stop = (id: string) => void cancel(id);

  // Rename is optimistic; a rejected write falls back to the stored title.
  const rename = async (id: string, renamedTitle: string) => {
    const storedTitle = nodes.find((card) => card.id === id)?.title;
    patchCard(id, { title: renamedTitle });
    const renameResponse = await apiJson(`/nodes/${id}`, "PATCH", { title: renamedTitle });
    if (!renameResponse.ok) {
      if (storedTitle) patchCard(id, { title: storedTitle });
      onError?.("Could not rename the card.");
    }
  };

  const remove = async (id: string) => {
    const deleteResponse = await apiJson(`/nodes/${id}`, "DELETE");
    if (!deleteResponse.ok) {
      onError?.("Could not delete the card.");
      return null;
    }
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
      setLoadError(failureMessage(loadCause));
    } finally {
      setLoading(false);
    }
  }, [burrowId]);

  const restore = async (id: string) => {
    const restoreResponse = await apiJson(`/nodes/${id}/restore`, "POST");
    if (!restoreResponse.ok) return onError?.("Could not restore the card.");
    await loadBurrow();
  };

  // Layout writes are invisible when they fail; report once instead.
  const persistLayout = (path: string, layoutBody: unknown) =>
    void apiJson(path, "PATCH", layoutBody).then((layoutResponse) => {
      if (!layoutResponse.ok) onError?.("Could not save the layout.");
    });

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

  // Reattach to anything still running, e.g. after a refresh.
  useEffect(() => {
    for (const card of nodes) {
      if (card.status !== "pending" || streamControllers.current.has(card.id)) continue;
      streamControllers.current.set(
        card.id,
        trackStream(() => card.id, (signal, onEvent) => attachApi(card.id, signal, onEvent)),
      );
    }
  }, [nodes]);

  useEffect(() => {
    const activeStreamControllers = streamControllers.current;
    return () => {
      activeStreamControllers.forEach((streamController) => streamController.abort());
      window.clearTimeout(cameraSaveTimer.current);
      // Leaving before the debounce must not lose the last pan.
      const lastCamera = pendingCamera.current;
      pendingCamera.current = null;
      if (lastCamera) void apiJson(`/burrows/${burrowId}`, "PATCH", { viewport: lastCamera });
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
    trackViewport,
    saveViewport,
  };
}
