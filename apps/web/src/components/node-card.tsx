import { memo, useEffect, useRef, useState, type CSSProperties } from "react";
import {
  assetDisplayName,
  assetHref,
  assetKindFromUrl,
  canRetryNode,
  type Coords,
  type Node as BurrowNode,
  type NodeStatus,
  type Preset,
  type Size,
  type Source,
} from "@burrowai/types";
import { Handle, NodeResizer, Position, type Node as FlowNode, type NodeProps } from "@xyflow/react";
import { motion } from "motion/react";
import { FollowUpDrawer } from "@/components/follow-up-drawer";
import { Markdown, Skeleton } from "@/components/markdown";
import { PredictionPanel } from "@/components/prediction";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { ShineBorder } from "@/components/ui/shine-border";
import { haptics } from "@/lib/haptics";
import { CARD_WIDTH } from "@/lib/layout";
import { useLiveContent } from "@/lib/live-content";
import { clampReading } from "@/lib/settings";
import { tokenLabel } from "@/lib/token-stats";
import { cn } from "@/lib/utils";

export type CardActions = {
  onFollowUp: (
    cardId: string,
    chosenPreset?: Preset,
    questionText?: string,
    predictionText?: string,
    uploadFiles?: File[],
  ) => void;
  onRetry: (cardId: string) => void;
  onStop: (cardId: string) => void;
  onRename: (cardId: string, nextTitle: string) => void;
  onDelete: (cardId: string) => void;
  onCopyCard: (cardId: string) => void;
  onResize: (cardId: string, resizedSize: Size, resizedPosition: Coords) => void;
  onTogglePin: (cardId: string) => void;
};

export type CardNodeData = {
  item: BurrowNode;
  presets: Preset[];
} & CardActions;

type CardFlowNode = FlowNode<CardNodeData, "card">;

const STATUS_DOT: Record<NodeStatus, string> = {
  pending: "bg-amber-500",
  answered: "bg-emerald-500",
  stopped: "bg-zinc-400",
  failed: "bg-red-500",
};

function PinIcon({ filled }: { filled: boolean }) {
  return (
    <svg
      viewBox="0 0 24 24"
      className="size-3.5"
      fill={filled ? "currentColor" : "none"}
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <path d="M9 4h6l-1 6 3 3v2H7v-2l3-3-1-6Z" />
      <path d="M12 15v5" />
    </svg>
  );
}

function DragGrip() {
  return (
    <span className="db-drag-grip" aria-hidden>
      <svg viewBox="0 0 6 10" fill="currentColor">
        <circle cx="1.5" cy="1.5" r="1" />
        <circle cx="4.5" cy="1.5" r="1" />
        <circle cx="1.5" cy="5" r="1" />
        <circle cx="4.5" cy="5" r="1" />
        <circle cx="1.5" cy="8.5" r="1" />
        <circle cx="4.5" cy="8.5" r="1" />
      </svg>
    </span>
  );
}

// Invisible DOM anchors on the top and bottom edges: React Flow measures them directly.
const INVISIBLE_HANDLE_STYLE: CSSProperties = {
  width: 1,
  height: 1,
  minWidth: 1,
  minHeight: 1,
  border: 0,
  opacity: 0,
};

function AttachmentStrip({ cardId, attachmentUrls }: { cardId: string; attachmentUrls: string[] }) {
  return (
    <div
      data-testid={`attachments-${cardId}`}
      className="flex shrink-0 flex-nowrap gap-1 overflow-x-auto border-t px-4 py-2 text-xs text-muted-foreground"
    >
      {attachmentUrls.map((attachmentUrl, attachmentIndex) => {
        const attachmentKind = assetKindFromUrl(attachmentUrl);
        const attachmentName = assetDisplayName(attachmentUrl);
        return (
          <a
            key={attachmentUrl}
            data-testid={`attachment-${cardId}-${attachmentIndex}`}
            href={assetHref(cardId, attachmentUrl)}
            target="_blank"
            rel="noreferrer"
            title={attachmentName}
            className="flex max-w-40 shrink-0 items-center gap-1.5 rounded-md border bg-muted/40 px-2 py-1 hover:text-foreground"
          >
            {attachmentKind === "image" ? (
              <img
                data-testid={`attachment-thumb-${cardId}-${attachmentIndex}`}
                src={assetHref(cardId, attachmentUrl, true)}
                alt=""
                loading="lazy"
                className="size-6 rounded object-cover"
              />
            ) : (
              <span
                data-testid={`attachment-pdf-${cardId}-${attachmentIndex}`}
                aria-hidden
                className="flex size-6 items-center justify-center rounded bg-muted font-semibold"
              >
                PDF
              </span>
            )}
            <span className="truncate">{attachmentName}</span>
          </a>
        );
      })}
    </div>
  );
}

// A source's own title wins; a URL-titled source shows its host instead of a
// long, unreadable link.
const sourceLabel = (source: Source) => {
  if (source.title && source.title !== source.url) return source.title;
  try {
    return new URL(source.url).hostname.replace(/^www\./, "");
  } catch {
    return source.url;
  }
};

const VISIBLE_SOURCES = 3;

function SourceLinks({ cardId, sources }: { cardId: string; sources: Source[] }) {
  const visibleSources = sources.slice(0, VISIBLE_SOURCES);
  const extraCount = sources.length - visibleSources.length;
  return (
    <div
      data-testid={`sources-${cardId}`}
      className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 px-4 pb-1 text-xs"
    >
      <span className="text-muted-foreground">Pages read</span>
      {visibleSources.map((source) => (
        <a
          key={source.url}
          href={source.url}
          target="_blank"
          rel="noreferrer"
          title={source.url}
          className="underline decoration-border underline-offset-2 hover:text-foreground"
        >
          {sourceLabel(source)}
        </a>
      ))}
      {extraCount > 0 && (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              className="text-muted-foreground underline decoration-dotted underline-offset-2 hover:text-foreground"
              aria-label={`Show all ${sources.length} pages read`}
            >
              +{extraCount} more
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="max-h-64 overflow-y-auto">
            {sources.map((source) => (
              <DropdownMenuItem key={source.url} asChild>
                <a
                  href={source.url}
                  target="_blank"
                  rel="noreferrer"
                  title={source.url}
                  className="block max-w-64 truncate"
                >
                  {sourceLabel(source)}
                </a>
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </div>
  );
}

function AnswerBody({
  cardNode,
  answerText,
  progressLines,
  readingScale,
}: {
  cardNode: BurrowNode;
  answerText: string;
  progressLines: string[];
  readingScale: number;
}) {
  const isStreaming = cardNode.status === "pending" && answerText.length > 0;
  const askedQuestion = cardNode.origin.question || cardNode.origin.preset?.label;
  return (
    <CardContent
      data-testid={`body-${cardNode.id}`}
      className="nodrag nopan nowheel min-h-0 flex-1 select-text overflow-y-auto overscroll-contain px-4 py-3 [mask-image:linear-gradient(to_bottom,black_88%,transparent)]"
      style={{ fontSize: `calc(var(--db-reading) * ${readingScale})` }}
    >
      {askedQuestion && (
        <blockquote data-testid={`prompt-${cardNode.id}`} className="db-origin-prompt">
          <p data-testid={`origin-${cardNode.id}`}>{askedQuestion}</p>
        </blockquote>
      )}
      {cardNode.origin.selectedText && (
        <div className="db-origin-quote">
          <p data-testid={`reference-${cardNode.id}`}>“{cardNode.origin.selectedText}”</p>
        </div>
      )}
      {cardNode.status === "pending" && !answerText && progressLines.length > 0 && (
        <ol
          data-testid={`progress-${cardNode.id}`}
          className="space-y-1 pb-2 text-xs text-muted-foreground"
        >
          {progressLines.map((progressLine, progressIndex) => (
            <li key={progressIndex}>{progressLine}</li>
          ))}
        </ol>
      )}
      {cardNode.status === "pending" && !answerText ? (
        <Skeleton>
          {progressLines.length === 0 && <span className="db-stalled">Researching…</span>}
        </Skeleton>
      ) : (
        <>
          <Markdown text={answerText} />
          {isStreaming && <span data-testid={`caret-${cardNode.id}`} className="db-caret" />}
        </>
      )}
    </CardContent>
  );
}

function CardMenu({
  cardNode,
  readingScale,
  onScaleText,
  onStartRename,
  onCopyCard,
  onDeleteCard,
}: {
  cardNode: BurrowNode;
  readingScale: number;
  onScaleText: (nextReadingScale: number) => void;
  onStartRename: () => void;
  onCopyCard: (cardId: string) => void;
  onDeleteCard: (cardId: string) => void;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button data-testid={`menu-${cardNode.id}`} size="xs" variant="ghost" aria-label="Card menu">
          ⋯
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" data-testid={`menu-panel-${cardNode.id}`}>
        <DropdownMenuItem
          data-testid={`copy-${cardNode.id}`}
          onSelect={() => onCopyCard(cardNode.id)}
        >
          Copy as Markdown
        </DropdownMenuItem>
        <DropdownMenuItem data-testid={`rename-${cardNode.id}`} onSelect={onStartRename}>
          Rename
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <div className="db-menu-row">
          <span>Text size</span>
          <div className="flex items-center gap-1">
            <Button
              data-testid={`font-down-${cardNode.id}`}
              size="xs"
              variant="outline"
              aria-label="Smaller text"
              onClick={() => onScaleText(clampReading(readingScale - 0.1))}
            >
              −
            </Button>
            <Button
              data-testid={`font-reset-${cardNode.id}`}
              size="xs"
              variant="ghost"
              aria-label="Reset text size"
              onClick={() => onScaleText(1)}
            >
              {Math.round(readingScale * 100)}%
            </Button>
            <Button
              data-testid={`font-up-${cardNode.id}`}
              size="xs"
              variant="outline"
              aria-label="Larger text"
              onClick={() => onScaleText(clampReading(readingScale + 0.1))}
            >
              +
            </Button>
          </div>
        </div>
        <DropdownMenuSeparator />
        <DropdownMenuItem
          data-testid={`delete-${cardNode.id}`}
          className="text-destructive"
          onSelect={() => onDeleteCard(cardNode.id)}
        >
          Delete node
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

// Everything below the card text: only some of it applies to any given card.
function CardDetails({
  cardNode,
  cardStatus,
  onPickFollowUp,
}: {
  cardNode: BurrowNode;
  cardStatus: NodeStatus;
  onPickFollowUp: (followUpQuestion: string) => void;
}) {
  const cardCanRetry = canRetryNode(cardNode);
  return (
    <>
      {cardNode.attachments.length > 0 && (
        <AttachmentStrip cardId={cardNode.id} attachmentUrls={cardNode.attachments} />
      )}
      {cardNode.sources.length > 0 && (
        <SourceLinks cardId={cardNode.id} sources={cardNode.sources} />
      )}
      {cardStatus === "answered" && cardNode.followups.length > 0 && (
        <div className="flex shrink-0 flex-wrap gap-1 px-4 pb-2">
          {cardNode.followups.map((followUpQuestion, chipIndex) => (
            <Button
              key={`${followUpQuestion}-${chipIndex}`}
              data-testid={`chip-${cardNode.id}-${chipIndex}`}
              size="xs"
              variant="outline"
              className="h-auto max-w-full whitespace-normal text-left font-normal"
              onClick={() => onPickFollowUp(followUpQuestion)}
            >
              {followUpQuestion}
            </Button>
          ))}
        </div>
      )}
      {cardStatus === "answered" && cardNode.ctxTokens !== undefined && (
        <div
          data-testid={`tokens-${cardNode.id}`}
          className="shrink-0 border-t px-4 py-1.5 font-mono text-[11px] text-muted-foreground"
        >
          ctx {tokenLabel(cardNode.ctxTokens)}
        </div>
      )}
      {cardCanRetry && (
        <div className="shrink-0 truncate border-t px-4 py-2 text-[11px] text-destructive">
          {cardStatus === "failed" ? "Failed" : "Stopped"}: {cardNode.error}
        </div>
      )}
    </>
  );
}

export const NodeCard = memo(function NodeCard({ data: cardPayload, selected }: NodeProps<CardFlowNode>) {
  const { item: cardNode, presets: followUpPresets } = cardPayload;
  const liveAnswer = useLiveContent(cardNode.id);
  const renderedText = liveAnswer.text || cardNode.markdown;
  const gapText = liveAnswer.gap || cardNode.gap || "";
  const cardElement = useRef<HTMLDivElement>(null);
  const [isDrawerOpen, setIsDrawerOpen] = useState(false);
  const [questionDraft, setQuestionDraft] = useState("");
  const [readingScale, setReadingScale] = useState(1);
  // A rename draft is the editable state: null means "show the stored title".
  const [titleDraft, setTitleDraft] = useState<string | null>(null);
  const { status: cardStatus } = cardNode;
  const cardCanRetry = canRetryNode(cardNode);
  // A stopped card is only a real partial answer when the user stopped it; an
  // interrupted run has a reason and offers Retry instead.
  const canAskFollowUp = cardStatus === "answered" || (cardStatus === "stopped" && !cardCanRetry);
  // Fixtures are older; a card created just now gets one entrance pulse.
  const [isNewlyCreated] = useState(() => Date.now() - cardNode.createdAt < 2000);

  useEffect(() => {
    if (isNewlyCreated) haptics.soft();
  }, [isNewlyCreated]);

  const commitRenamedTitle = () => {
    if (titleDraft === null) return;
    const nextTitle = titleDraft.trim();
    setTitleDraft(null);
    if (nextTitle && nextTitle !== cardNode.title) cardPayload.onRename(cardNode.id, nextTitle);
  };

  return (
    <motion.div
      ref={cardElement}
      data-testid={`card-${cardNode.id}`}
      data-card-id={cardNode.id}
      data-status={cardStatus}
      data-pinned={cardNode.pinned ? "true" : "false"}
      data-root={cardNode.parentId === null ? "true" : "false"}
      data-focused={selected ? "true" : "false"}
      className="db-card relative flex h-full w-full flex-col rounded-xl"
      initial={isNewlyCreated ? { scale: 0.9 } : false}
      animate={
        isNewlyCreated
          ? {
              scale: 1,
              boxShadow: [
                "0 0 0 0 rgba(99,102,241,0)",
                "0 0 22px 3px rgba(99,102,241,0.35)",
                "0 0 0 0 rgba(99,102,241,0)",
              ],
            }
          : undefined
      }
      transition={{
        scale: { type: "spring", stiffness: 300, damping: 22 },
        boxShadow: { duration: 0.6, ease: "easeOut" },
      }}
    >
      {selected && (
        <ShineBorder
          borderWidth={2}
          duration={9}
          shineColor={["#34d399", "#38bdf8", "#a78bfa"]}
        />
      )}
      <NodeResizer
        minWidth={CARD_WIDTH}
        minHeight={160}
        handleClassName="db-resize-handle"
        lineClassName="db-resize-line"
        onResizeEnd={(_event, resizeParams) =>
          cardPayload.onResize(
            cardNode.id,
            { width: Math.round(resizeParams.width), height: Math.round(resizeParams.height) },
            { x: resizeParams.x, y: resizeParams.y },
          )
        }
      />
      <Handle
        id="in"
        type="target"
        position={Position.Top}
        isConnectable={false}
        style={INVISIBLE_HANDLE_STYLE}
      />
      <Handle
        id="out"
        type="source"
        position={Position.Bottom}
        isConnectable={false}
        style={INVISIBLE_HANDLE_STYLE}
      />
      <Card className="db-card-surface min-h-0 flex-1 gap-0 overflow-hidden py-0">
        <div className="db-card-head" title="Drag to move">
          <DragGrip />
          <span className={cn("size-2 shrink-0 rounded-full", STATUS_DOT[cardStatus])} />
          {cardNode.parentId === null && <span className="db-root-badge">Root</span>}
          {titleDraft !== null ? (
            <Input
              autoFocus
              data-testid={`rename-input-${cardNode.id}`}
              value={titleDraft}
              onChange={(changeEvent) => setTitleDraft(changeEvent.target.value)}
              onBlur={commitRenamedTitle}
              onKeyDown={(keyEvent) => {
                if (keyEvent.key === "Enter") commitRenamedTitle();
                if (keyEvent.key === "Escape") setTitleDraft(null);
              }}
              className="h-6 min-w-0 flex-1 px-1 text-sm"
            />
          ) : (
            <h3 className="db-card-title">{cardNode.title}</h3>
          )}
          <div className="db-card-actions">
            {cardStatus === "pending" && (
              <Button
                data-testid={`stop-${cardNode.id}`}
                size="xs"
                variant="ghost"
                onClick={() => cardPayload.onStop(cardNode.id)}
              >
                Stop
              </Button>
            )}
            {cardCanRetry && (
              <Button
                data-testid={`retry-${cardNode.id}`}
                size="xs"
                className="bg-emerald-600 text-white hover:bg-emerald-700"
                onClick={() => cardPayload.onRetry(cardNode.id)}
              >
                Retry
              </Button>
            )}
            <Button
              data-testid={`pin-${cardNode.id}`}
              size="xs"
              variant="ghost"
              aria-label={cardNode.pinned ? "Unpin card" : "Pin card"}
              aria-pressed={Boolean(cardNode.pinned)}
              className={cn("db-pin-button", cardNode.pinned && "db-pin-button-active")}
              onClick={() => cardPayload.onTogglePin(cardNode.id)}
            >
              <PinIcon filled={Boolean(cardNode.pinned)} />
            </Button>
            <CardMenu
              cardNode={cardNode}
              readingScale={readingScale}
              onScaleText={setReadingScale}
              onStartRename={() => setTitleDraft(cardNode.title)}
              onCopyCard={cardPayload.onCopyCard}
              onDeleteCard={cardPayload.onDelete}
            />
          </div>
        </div>

        <AnswerBody
          cardNode={cardNode}
          answerText={renderedText}
          progressLines={liveAnswer.progress}
          readingScale={readingScale}
        />

        <CardDetails
          cardNode={cardNode}
          cardStatus={cardStatus}
          onPickFollowUp={(followUpQuestion) => {
            setQuestionDraft(followUpQuestion);
            setIsDrawerOpen(true);
          }}
        />
      </Card>

      {cardNode.prediction && (
        <PredictionPanel
          id={cardNode.id}
          prediction={cardNode.prediction}
          gap={gapText}
          status={cardStatus}
        />
      )}

      {canAskFollowUp && (
        <FollowUpDrawer
          cardNode={cardNode}
          presets={followUpPresets}
          questionDraft={questionDraft}
          onQuestionDraftChange={setQuestionDraft}
          isOpen={isDrawerOpen}
          cardElement={cardElement}
          onDrawerOpenChange={setIsDrawerOpen}
          onSubmitFollowUp={cardPayload.onFollowUp}
        />
      )}
    </motion.div>
  );
});
