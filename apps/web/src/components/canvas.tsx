import "@xyflow/react/dist/style.css";
import { useEffect, useMemo, useRef, useState } from "react";
import type { Coords, Node as BurrowNode, Preset, Size, Viewport } from "@burrowai/types";
import {
  Background,
  MarkerType,
  ReactFlow,
  type Edge,
  type Node as FlowNode,
  type NodeChange,
  type NodeTypes,
} from "@xyflow/react";
import { NodeCard, type CardActions, type CardNodeData } from "@/components/node-card";
import { haptics } from "@/lib/haptics";
import { CARD_HEIGHT, CARD_WIDTH, descendantsOf } from "@/lib/layout";

const nodeTypes = { card: NodeCard } as NodeTypes;

type Props = {
  nodes: BurrowNode[];
  presets: Preset[];
  actions: CardActions;
  onMove: (id: string, position: Coords) => void;
  onCameraMove: (viewport: Viewport) => void;
  onMoveEnd: (viewport: Viewport) => void;
  viewport: Viewport;
  onReady: () => void;
};

export function Canvas({
  nodes,
  presets,
  actions,
  onMove,
  onCameraMove,
  onMoveEnd,
  viewport,
  onReady,
}: Props) {
  // Coordinates are server-owned; the local copy only spans the drag itself.
  const [pos, setPos] = useState<Record<string, Coords>>({});
  // Resize is live; the local box only spans the gesture, then the save lands.
  const [liveSize, setLiveSize] = useState<Record<string, Size>>({});
  // Clicking a card raises it, so a card resized over a sibling stays reachable.
  const [raisedId, setRaisedId] = useState<string | null>(null);

  // Stored layout is the source of truth; a gesture only overrides it until release.
  useEffect(() => {
    setPos({});
    setLiveSize({});
  }, [nodes]);

  const branch = useRef<{
    ids: string[];
    anchor: Coords;
    base: Map<string, Coords>;
  } | null>(null);

  // React Flow owns drag updates; the server owns the persisted position.
  const onNodesChange = (changes: NodeChange<FlowNode<CardNodeData>>[]) => {
    // Raising happens outside the updater below, which must stay pure: React
    // may run an updater twice. A resize raises its card so it is never under
    // a sibling once the box grows.
    for (const change of changes) {
      if (
        (change.type === "select" && change.selected) ||
        (change.type === "dimensions" && change.resizing)
      ) {
        setRaisedId(change.id);
        break;
      }
    }

    setPos((current) => {
      let next: Record<string, Coords> | null = null;
      for (const change of changes) {
        if (change.type !== "position" || !change.position) continue;
        next ??= { ...current };
        next[change.id] = change.position;
      }
      return next ?? current;
    });

    // React Flow emits dimensions on every pointer move; mirror them locally so
    // the card follows the finger instead of waiting for the save on release.
    setLiveSize((current) => {
      let next: Record<string, Size> | null = null;
      for (const change of changes) {
        if (change.type !== "dimensions" || !change.dimensions || !change.resizing) continue;
        next ??= { ...current };
        next[change.id] = {
          width: change.dimensions.width,
          height: change.dimensions.height,
        };
      }
      return next ?? current;
    });
  };

  const onNodeDragStart = (event: MouseEvent | TouchEvent, node: FlowNode<CardNodeData>) => {
    haptics.dragStart();
    branch.current =
      "shiftKey" in event && event.shiftKey
        ? {
            ids: descendantsOf(nodes, node.id),
            anchor: { ...node.position },
            base: new Map(nodes.map((item) => [item.id, item.position])),
          }
        : null;
  };

  // Shift-drag carries the whole branch: descendants inherit the anchor delta.
  const onNodeDrag = (_event: MouseEvent | TouchEvent, node: FlowNode<CardNodeData>) => {
    const active = branch.current;
    if (!active) return;
    const dx = node.position.x - active.anchor.x;
    const dy = node.position.y - active.anchor.y;
    setPos((current) => {
      const next = { ...current, [node.id]: node.position };
      for (const id of active.ids) {
        const base = active.base.get(id);
        if (base) next[id] = { x: base.x + dx, y: base.y + dy };
      }
      return next;
    });
  };

  const onNodeDragStop = (_event: MouseEvent | TouchEvent, node: FlowNode<CardNodeData>) => {
    haptics.dragEnd();
    const active = branch.current;
    branch.current = null;
    onMove(node.id, node.position);
    for (const id of active?.ids ?? []) {
      const at = pos[id];
      if (at) onMove(id, at);
    }
  };

  // One data object per card, rebuilt only when its inputs change, so React
  // Flow skips unchanged cards while the list or a drag re-renders.
  const data = useMemo(() => {
    const byId = new Map<string, CardNodeData>();
    for (const item of nodes) byId.set(item.id, { item, presets, ...actions });
    return byId;
  }, [nodes, presets, actions]);

  const flowNodes = useMemo(
    () =>
      [...data.values()].map((entry): FlowNode<CardNodeData> => {
        const size = liveSize[entry.item.id] ?? entry.item.size;
        return {
          id: entry.item.id,
          type: "card",
          position: pos[entry.item.id] ?? entry.item.position,
          // A resized card keeps its own box; an untouched one sizes to content.
          style: {
            width: size?.width ?? CARD_WIDTH,
            height: size?.height,
            zIndex: entry.item.id === raisedId ? 1 : 0,
          },
          // Seed size: the camera and first paint have geometry before measurement.
          measured: { width: CARD_WIDTH, height: CARD_HEIGHT },
          initialWidth: CARD_WIDTH,
          initialHeight: CARD_HEIGHT,
          dragHandle: ".db-card-head",
          data: entry,
        };
      }),
    [data, pos, liveSize, raisedId],
  );

  const edges: Edge[] = nodes.flatMap((item) => {
    const parentId = item.parentId;
    if (!parentId || !data.has(parentId)) return [];
    return [
      {
        id: `${parentId}-${item.id}`,
        source: parentId,
        target: item.id,
        sourceHandle: "out",
        targetHandle: "in",
        type: "smoothstep",
        style: { stroke: "var(--muted-foreground)", strokeWidth: 1.5 },
        markerEnd: { type: MarkerType.ArrowClosed, color: "var(--muted-foreground)" },
      },
    ];
  });

  return (
    <div data-testid="canvas" className="h-full w-full">
      <ReactFlow
        nodes={flowNodes}
        edges={edges}
        nodeTypes={nodeTypes}
        // The camera is restored exactly, never fitted.
        defaultViewport={viewport}
        onInit={onReady}
        onNodesChange={onNodesChange}
        onNodeDragStart={onNodeDragStart}
        onNodeDrag={onNodeDrag}
        onNodeDragStop={onNodeDragStop}
        onMove={(_event, next) => onCameraMove(next)}
        onMoveEnd={(_event, next) => onMoveEnd(next)}
        nodesConnectable={false}
        // The canvas owns z-order: the last clicked card sits on top.
        elevateNodesOnSelect={false}
        // Shift is ours: it drags a branch, so React Flow must not treat it as
        // a selection modifier.
        selectionKeyCode={null}
        multiSelectionKeyCode={null}
        minZoom={0.2}
        maxZoom={2}
        // Two-finger scroll pans the plane; ⌘/ctrl + scroll still zooms.
        panOnScroll
        proOptions={{ hideAttribution: true }}
      >
        <Background gap={24} />
      </ReactFlow>
    </div>
  );
}
