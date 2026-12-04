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

const flowNodeTypes = { card: NodeCard } as NodeTypes;

type CardFlowNode = FlowNode<CardNodeData, "card">;
// A node React Flow measures: the stored card plus its seeded box.
type SeedFlowNode = FlowNode<Pick<CardNodeData, "item">, "card">;

function seedFlowNode(storedCard: BurrowNode): SeedFlowNode {
  const cardWidth = storedCard.size?.width ?? CARD_WIDTH;
  const cardHeight = storedCard.size?.height ?? CARD_HEIGHT;
  return {
    id: storedCard.id,
    type: "card",
    position: storedCard.position,
    style: { width: cardWidth, height: storedCard.size?.height },
    measured: { width: cardWidth, height: cardHeight },
    dragHandle: ".db-card-head",
    data: { item: storedCard },
  };
}

type CanvasProps = {
  nodes: BurrowNode[];
  presets: Preset[];
  actions: CardActions;
  onMove: (cardId: string, cardPosition: Coords) => void;
  onCameraMove: (camera: Viewport) => void;
  onMoveEnd: (camera: Viewport) => void;
  viewport: Viewport;
  onReady: () => void;
};

export function Canvas({
  nodes: burrowNodes,
  presets: followUpPresets,
  actions: cardActions,
  onMove: onCardMove,
  onCameraMove,
  onMoveEnd: onCameraMoveEnd,
  viewport: storedViewport,
  onReady: onCanvasReady,
}: CanvasProps) {
  // One data object per card, rebuilt only when its inputs change: a resize
  // re-renders the flow many times, and a fresh object each time would restart it.
  const cardDataById = useMemo(() => {
    const cardData = new Map<string, CardNodeData>();
    for (const storedCard of burrowNodes) {
      cardData.set(storedCard.id, { item: storedCard, presets: followUpPresets, ...cardActions });
    }
    return cardData;
  }, [burrowNodes, followUpPresets, cardActions]);

  const [measuredFlowNodes, setMeasuredFlowNodes] = useState<SeedFlowNode[]>(() =>
    burrowNodes.map(seedFlowNode),
  );

  useEffect(() => {
    setMeasuredFlowNodes((currentFlowNodes) => {
      const flowNodeById = new Map(currentFlowNodes.map((flowNode) => [flowNode.id, flowNode]));
      const nextFlowNodes = burrowNodes.map(
        (storedCard) => flowNodeById.get(storedCard.id) ?? seedFlowNode(storedCard),
      );
      const isUnchanged =
        nextFlowNodes.length === currentFlowNodes.length &&
        nextFlowNodes.every(
          (flowNode, nodeIndex) => flowNode.id === currentFlowNodes[nodeIndex].id,
        );
      return isUnchanged ? currentFlowNodes : nextFlowNodes;
    });
  }, [burrowNodes]);

  const topCardId = useRef<string | null>(null);

  const handleNodesChange = useCallback((nodeChanges: NodeChange<SeedFlowNode>[]) => {
    for (const nodeChange of nodeChanges) {
      if (
        (nodeChange.type === "select" && nodeChange.selected) ||
        (nodeChange.type === "dimensions" && nodeChange.resizing)
      ) {
        topCardId.current = nodeChange.id;
        break;
      }
    }
    setMeasuredFlowNodes((currentFlowNodes) => applyNodeChanges(nodeChanges, currentFlowNodes));
  }, []);

  const dragBranch = useRef<{
    branchCardIds: string[];
    dragAnchor: Coords;
    branchStartPositions: Map<string, Coords>;
  } | null>(null);

  const handleNodeDragStart = (
    dragEvent: MouseEvent | TouchEvent,
    draggedNode: SeedFlowNode,
  ) => {
    haptics.dragStart();
    dragBranch.current =
      "shiftKey" in dragEvent && dragEvent.shiftKey
        ? {
            branchCardIds: descendantsOf(burrowNodes, draggedNode.id),
            dragAnchor: { ...draggedNode.position },
            branchStartPositions: new Map(
              burrowNodes.map((storedCard) => [storedCard.id, storedCard.position]),
            ),
          }
        : null;
  };

  const handleNodeDrag = (_dragEvent: MouseEvent | TouchEvent, draggedNode: SeedFlowNode) => {
    const draggedBranch = dragBranch.current;
    if (!draggedBranch) return;
    const dragDeltaX = draggedNode.position.x - draggedBranch.dragAnchor.x;
    const dragDeltaY = draggedNode.position.y - draggedBranch.dragAnchor.y;
    const branchCardIds = new Set(draggedBranch.branchCardIds);
    setMeasuredFlowNodes((currentFlowNodes) =>
      currentFlowNodes.map((flowNode) => {
        if (flowNode.id === draggedNode.id) return { ...flowNode, position: draggedNode.position };
        if (!branchCardIds.has(flowNode.id)) return flowNode;
        const startPosition = draggedBranch.branchStartPositions.get(flowNode.id);
        return startPosition
          ? {
              ...flowNode,
              position: { x: startPosition.x + dragDeltaX, y: startPosition.y + dragDeltaY },
            }
          : flowNode;
      }),
    );
  };

  const handleNodeDragStop = (_dragEvent: MouseEvent | TouchEvent, draggedNode: SeedFlowNode) => {
    haptics.dragEnd();
    const draggedBranch = dragBranch.current;
    dragBranch.current = null;
    onCardMove(draggedNode.id, draggedNode.position);
    const dragDeltaX = draggedBranch ? draggedNode.position.x - draggedBranch.dragAnchor.x : 0;
    const dragDeltaY = draggedBranch ? draggedNode.position.y - draggedBranch.dragAnchor.y : 0;
    for (const branchCardId of draggedBranch?.branchCardIds ?? []) {
      const startPosition = draggedBranch?.branchStartPositions.get(branchCardId);
      if (startPosition) {
        onCardMove(branchCardId, {
          x: startPosition.x + dragDeltaX,
          y: startPosition.y + dragDeltaY,
        });
      }
    }
  };

  // One pass builds the cards and their parent links from the same data map.
  const { flowNodes, edges: parentEdges } = useMemo(() => {
    const flowCards = measuredFlowNodes.flatMap((flowNode): CardFlowNode[] => {
      const cardData = cardDataById.get(flowNode.id);
      if (!cardData) return [];
      const hasStoredSize =
        flowNode.width != null || flowNode.height != null || flowNode.style?.height != null;
      return [
        {
          ...flowNode,
          className: hasStoredSize ? "db-sized" : "db-auto",
          style: { ...flowNode.style, zIndex: flowNode.id === topCardId.current ? 1 : 0 },
          data: cardData,
        },
      ];
    });
    const links = burrowNodes.flatMap((storedCard): Edge[] => {
      const parentCardId = storedCard.parentId;
      if (!parentCardId || !cardDataById.has(parentCardId)) return [];
      return [
        {
          id: `${parentCardId}-${storedCard.id}`,
          source: parentCardId,
          target: storedCard.id,
          sourceHandle: "out",
          targetHandle: "in",
          type: "smoothstep",
          style: { stroke: "var(--muted-foreground)", strokeWidth: 1.5 },
          markerEnd: { type: MarkerType.ArrowClosed, color: "var(--muted-foreground)" },
        },
      ];
    });
    return { flowNodes: flowCards, edges: links };
  }, [measuredFlowNodes, burrowNodes, cardDataById]);

  return (
    <div data-testid="canvas" className="h-full w-full">
      <ReactFlow
        nodes={flowNodes}
        edges={parentEdges}
        nodeTypes={flowNodeTypes}
        // The camera is restored exactly, never fitted.
        defaultViewport={storedViewport}
        onInit={onCanvasReady}
        onNodesChange={handleNodesChange}
        onNodeDragStart={handleNodeDragStart}
        onNodeDrag={handleNodeDrag}
        onNodeDragStop={handleNodeDragStop}
        onMove={(_moveEvent, nextCamera) => onCameraMove(nextCamera)}
        onMoveEnd={(_moveEvent, settledCamera) => onCameraMoveEnd(settledCamera)}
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
