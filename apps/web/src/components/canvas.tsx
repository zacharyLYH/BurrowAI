import "@xyflow/react/dist/style.css";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Coords, Node as BurrowNode, Preset, Viewport } from "@burrowai/types";
import {
  applyNodeChanges,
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

type CardFlowNode = FlowNode<CardNodeData, "card">;
type SeedNode = FlowNode<Pick<CardNodeData, "item">, "card">;

function seed(item: BurrowNode): SeedNode {
  const width = item.size?.width ?? CARD_WIDTH;
  const height = item.size?.height ?? CARD_HEIGHT;
  return {
    id: item.id,
    type: "card",
    position: item.position,
    style: { width, height: item.size?.height },
    measured: { width, height },
    dragHandle: ".db-card-head",
    data: { item },
  };
}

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
  // One data object per card, rebuilt only when its inputs change.
  const cardData = useMemo(() => {
    const byId = new Map<string, CardNodeData>();
    for (const item of nodes) byId.set(item.id, { item, presets, ...actions });
    return byId;
  }, [nodes, presets, actions]);

  const [flow, setFlow] = useState<SeedNode[]>(() => nodes.map(seed));

  useEffect(() => {
    setFlow((current) => {
      const byId = new Map(current.map((node) => [node.id, node]));
      const next = nodes.map((item) => byId.get(item.id) ?? seed(item));
      const same =
        next.length === current.length &&
        next.every((node, index) => node.id === current[index].id);
      return same ? current : next;
    });
  }, [nodes]);

  const raised = useRef<string | null>(null);

  const onNodesChange = useCallback((changes: NodeChange<SeedNode>[]) => {
    for (const change of changes) {
      if (
        (change.type === "select" && change.selected) ||
        (change.type === "dimensions" && change.resizing)
      ) {
        raised.current = change.id;
        break;
      }
    }
    setFlow((current) => applyNodeChanges(changes, current));
  }, []);

  const branch = useRef<{
    ids: string[];
    anchor: Coords;
    base: Map<string, Coords>;
  } | null>(null);

  const onNodeDragStart = (event: MouseEvent | TouchEvent, node: SeedNode) => {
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

  const onNodeDrag = (_event: MouseEvent | TouchEvent, node: SeedNode) => {
    const active = branch.current;
    if (!active) return;
    const dx = node.position.x - active.anchor.x;
    const dy = node.position.y - active.anchor.y;
    const ids = new Set(active.ids);
    setFlow((current) =>
      current.map((entry) => {
        if (entry.id === node.id) return { ...entry, position: node.position };
        if (!ids.has(entry.id)) return entry;
        const base = active.base.get(entry.id);
        return base ? { ...entry, position: { x: base.x + dx, y: base.y + dy } } : entry;
      }),
    );
  };

  const onNodeDragStop = (_event: MouseEvent | TouchEvent, node: SeedNode) => {
    haptics.dragEnd();
    const active = branch.current;
    branch.current = null;
    onMove(node.id, node.position);
    const dx = active ? node.position.x - active.anchor.x : 0;
    const dy = active ? node.position.y - active.anchor.y : 0;
    for (const id of active?.ids ?? []) {
      const base = active?.base.get(id);
      if (base) onMove(id, { x: base.x + dx, y: base.y + dy });
    }
  };

  const flowNodes = useMemo(
    () =>
      flow.flatMap((node): CardFlowNode[] => {
        const data = cardData.get(node.id);
        if (!data) return [];
        const sized = node.width != null || node.height != null || node.style?.height != null;
        return [
          {
            ...node,
            className: sized ? "db-sized" : "db-auto",
            style: { ...node.style, zIndex: node.id === raised.current ? 1 : 0 },
            data,
          },
        ];
      }),
    [flow, cardData],
  );

  const edges: Edge[] = nodes.flatMap((item) => {
    const parentId = item.parentId;
    if (!parentId || !cardData.has(parentId)) return [];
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
        deleteKeyCode={null}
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
