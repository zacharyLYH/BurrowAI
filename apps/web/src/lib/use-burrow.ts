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

const SETTLED: ReadonlySet<Event["type"]> = new Set(["node.done", "node.error"]);

const reason = (cause: unknown) => (cause instanceof Error ? cause.message : "Failed");

// One payload for a new ask and a retry; a retry only pins the existing row.
const payload = (
  origin: Origin,
  parentId: string | null,
  options: { nodeId?: string; burrowId?: string; prediction?: string } = {},
) => ({ parentId, origin, ...options });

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

  const controllers = useRef(new Map<string, AbortController>());
  const viewportTimer = useRef<number | undefined>(undefined);
  const pendingViewport = useRef<Viewport | null>(null);

  const patch = (id: string, next: Partial<BurrowNode>) =>
    setNodes((current) => current.map((node) => (node.id === id ? { ...node, ...next } : node)));

  const upsert = (node: BurrowNode) =>
    setNodes((current) =>
      current.some((item) => item.id === node.id)
        ? current.map((item) => (item.id === node.id ? node : item))
        : [...current, node],
    );

  const applyEvent = (id: string, event: Event) => {
    switch (event.type) {
      // The server sends the row it wrote, so placement and defaults live once.
      case "node.pending":
        upsert(event.node);
        break;
      case "node.meta":
        patch(id, {
          title: event.title,
          sources: event.sources,
          followups: event.followups,
          attachments: event.attachments,
          ctxTokens: event.ctxTokens,
        });
        break;
      case "node.progress":
        liveContent.progress(id, event.line);
        break;
      case "node.token":
        liveContent.token(id, event.text);
        break;
      case "node.gap.token":
        liveContent.gap(id, event.text);
        break;
      case "node.done":
      case "node.error":
        liveContent.reset(id);
        setNodes((current) => current.map((node) => (node.id === id ? event.node : node)));
        break;
    }
  };

  // A card that exists shows its own error; a start that never made one has no
  // card, so the caller's toast is the only place left.
  const fail = (id: string | null, error: string) =>
    id
      ? patch(id, { status: "failed", error })
      : onError?.(`Could not start this answer (${error})`);

  // One owner for a node's controller: the first settled event wins, and a
  // stream that ends without one is a failure rather than a silent hang.
  const track = (
    current: () => string | null,
    controller: AbortController,
    run: (onEvent: (event: Event) => void) => Promise<void>,
  ) => {
    let settled = false;
    void run((event) => {
      if (SETTLED.has(event.type)) settled = true;
      applyEvent(current() ?? event.nodeId, event);
    })
      .then(() => {
        if (!settled) fail(current(), "Stream ended");
      })
      .catch((cause) => {
        if (!controller.signal.aborted) fail(current(), reason(cause));
      })
      .finally(() => {
        const id = current();
        if (id && controllers.current.get(id) === controller) controllers.current.delete(id);
      });
    return controller;
  };

  const begin = (
    id: string,
    run: (signal: AbortSignal, onEvent: (event: Event) => void) => Promise<void>,
  ) => {
    const controller = new AbortController();
    controllers.current.set(id, controller);
    track(() => id, controller, (onEvent) => run(controller.signal, onEvent));
  };

  const ask = (parentId: string | null, origin: Origin, prediction?: string, files?: File[]) => {
    const asked = { ...origin, question: origin.question.trim() };
    const controller = new AbortController();
    let id: string | null = null;

    track(() => id, controller, (onEvent) =>
      askApi(
        { ...payload(asked, parentId, { burrowId, prediction }), files },
        controller.signal,
        (event) => {
          // The first event is the stored row: adopt its id, then follow it.
          if (!id) {
            id = event.nodeId;
            setFocusId(id);
            controllers.current.set(id, controller);
          }
          onEvent(event);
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
    const node = nodes.find((item) => item.id === id);
    if (!node) return;
    liveContent.reset(id);
    const origin = node.origin;
    begin(id, (signal, onEvent) =>
      askApi(
        payload(origin, node.parentId, { nodeId: id, prediction: node.prediction }),
        signal,
        onEvent,
      ),
    );
  };

  const stop = (id: string) => void cancel(id);

  // Rename is optimistic; a rejected write falls back to the stored title.
  const rename = async (id: string, next: string) => {
    const before = nodes.find((node) => node.id === id)?.title;
    patch(id, { title: next });
    const response = await apiJson(`/nodes/${id}`, "PATCH", { title: next });
    if (!response.ok) {
      if (before) patch(id, { title: before });
      onError?.("Could not rename the card.");
    }
  };

  const remove = async (id: string) => {
    const response = await apiJson(`/nodes/${id}`, "DELETE");
    if (!response.ok) {
      onError?.("Could not delete the card.");
      return null;
    }
    const { ids } = (await response.json()) as { ids: string[] };
    for (const gone of ids) {
      controllers.current.get(gone)?.abort();
      controllers.current.delete(gone);
      liveContent.reset(gone);
    }
    setNodes((current) => current.filter((node) => !ids.includes(node.id)));
    return ids;
  };

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError("");
    try {
      const response = await apiFetch(`/api/burrows/${burrowId}`);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const data = (await response.json()) as { burrow: Burrow; nodes: BurrowNode[] };
      setViewport(data.burrow.viewport);
      setNodes(data.nodes);
    } catch (cause) {
      setLoadError(reason(cause));
    } finally {
      setLoading(false);
    }
  }, [burrowId]);

  const restore = async (id: string) => {
    const response = await apiJson(`/nodes/${id}/restore`, "POST");
    if (!response.ok) return onError?.("Could not restore the card.");
    await load();
  };

  // Layout writes are invisible when they fail; report once instead.
  const persist = (path: string, body: unknown) =>
    void apiJson(path, "PATCH", body).then((response) => {
      if (!response.ok) onError?.("Could not save the layout.");
    });

  // Drag stop writes one position; the server is the only source of layout.
  const moveNode = (id: string, position: Coords) => {
    patch(id, { position });
    persist(`/nodes/${id}`, { position });
  };

  // Resize end writes the box and the anchor, so edge/corner drags survive a reload.
  const resizeNode = (id: string, size: Size, position: Coords) => {
    patch(id, { size, position });
    persist(`/nodes/${id}`, { size, position });
  };

  // One shared camera per burrow, so pan and zoom survive a reload.
  // onMove keeps the latest camera without re-rendering the workspace; if the
  // user leaves before onMoveEnd, the unmount flush still has the last frame.
  const trackViewport = (next: Viewport) => {
    pendingViewport.current = next;
  };

  const saveViewport = (next: Viewport) => {
    setViewport(next);
    pendingViewport.current = next;
    window.clearTimeout(viewportTimer.current);
    viewportTimer.current = window.setTimeout(() => {
      const last = pendingViewport.current;
      if (!last) return;
      pendingViewport.current = null;
      persist(`/burrows/${burrowId}`, { viewport: last });
    }, 300);
  };

  useEffect(() => {
    void load();
  }, [load]);

  // Reattach to anything still running, e.g. after a refresh.
  useEffect(() => {
    for (const node of nodes) {
      if (node.status !== "pending" || controllers.current.has(node.id)) continue;
      begin(node.id, (signal, onEvent) => attachApi(node.id, signal, onEvent));
    }
  }, [nodes]);

  useEffect(() => {
    const active = controllers.current;
    return () => {
      active.forEach((controller) => controller.abort());
      window.clearTimeout(viewportTimer.current);
      // Leaving before the debounce must not lose the last pan.
      const last = pendingViewport.current;
      pendingViewport.current = null;
      if (last) void apiJson(`/burrows/${burrowId}`, "PATCH", { viewport: last });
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
    reload: load,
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
