import { useEffect, useState } from "react";
import type { Recap, RecapScript } from "@burrowai/types";
import { Bubble, BubbleContent, BubbleGroup } from "@/components/ui/bubble";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Sheet, SheetClose, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import { apiFetch } from "@/lib/api";
import { useRecaps } from "@/lib/use-recaps";

const ago = (createdAt: number) => {
  const minutes = Math.max(0, Math.round((Date.now() - createdAt) / 60_000));
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} ${hours === 1 ? "hour" : "hours"} ago`;
  const days = Math.round(hours / 24);
  return `${days} ${days === 1 ? "day" : "days"} ago`;
};

const audioUrl = (burrowId: string, recapId: string) =>
  `/api/burrows/${burrowId}/recaps/${recapId}/audio`;

function ProgressLine({ detail }: { detail: string }) {
  return (
    <div
      data-testid="recap-progress"
      className="flex items-center gap-2 text-xs text-muted-foreground"
    >
      <span className="size-1.5 animate-pulse rounded-full bg-emerald-600" aria-hidden />
      <span className="min-w-0 flex-1">{detail}</span>
    </div>
  );
}

function DraftSkeleton() {
  return (
    <div className="space-y-2" aria-hidden>
      <Skeleton className="h-9 w-full" />
      <Skeleton className="h-2.5 w-full" />
      <Skeleton className="h-2.5 w-4/5" />
      <Skeleton className="h-2.5 w-3/5" />
    </div>
  );
}

function Transcript({ script }: { script: RecapScript }) {
  return (
    <details data-testid="recap-transcript">
      <summary className="cursor-pointer text-xs text-muted-foreground">Transcript</summary>
      <BubbleGroup className="mt-2">
        {script.turns.map((turn, index) => {
          const isTheo = turn.speaker === "theo";
          return (
            <div
              key={`${turn.speaker}-${index}`}
              className={`flex w-full items-end gap-2 ${isTheo ? "flex-row-reverse" : ""}`}
            >
              <span
                aria-label={turn.speaker}
                className={`flex size-6 shrink-0 items-center justify-center rounded-full text-[10px] font-semibold uppercase ${
                  isTheo
                    ? "bg-primary text-primary-foreground"
                    : "bg-muted text-muted-foreground"
                }`}
              >
                {turn.speaker.slice(0, 1)}
              </span>
              <div
                className={`flex min-w-0 flex-1 flex-col gap-1 ${
                  isTheo ? "items-end" : "items-start"
                }`}
              >
                <span className="px-1 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
                  {turn.speaker}
                </span>
                <Bubble variant={isTheo ? "default" : "muted"}>
                  <BubbleContent
                    className={`text-xs leading-snug ${
                      isTheo ? "rounded-br-sm" : "rounded-bl-sm"
                    }`}
                  >
                    {turn.text}
                  </BubbleContent>
                </Bubble>
              </div>
            </div>
          );
        })}
      </BubbleGroup>
    </details>
  );
}

function CurrentRecapCard({
  burrowId,
  recap,
  script,
  liveDetail,
  onDelete,
}: {
  burrowId: string;
  recap: Recap;
  script: RecapScript | null;
  liveDetail: string | null;
  onDelete: () => void;
}) {
  return (
    <Card data-testid="recap-current" className="gap-2 p-3">
      <div className="flex items-baseline justify-between gap-2">
        <span className="min-w-0 truncate text-sm font-semibold">
          {script?.title ?? recap.title ?? "New recap"}
        </span>
        <span className="db-hint shrink-0">
          {recap.state === "ready" ? `generated ${ago(recap.createdAt)}` : "in progress"}
        </span>
      </div>

      {liveDetail && <ProgressLine detail={liveDetail} />}

      {recap.state === "ready" ? (
        <audio
          data-testid="recap-player"
          controls
          preload="metadata"
          className="w-full"
          src={audioUrl(burrowId, recap.id)}
        />
      ) : (
        <Skeleton className="h-9 w-full" aria-hidden />
      )}

      <div className="flex items-center justify-between gap-2">
        {recap.state === "ready" ? (
          <a
            data-testid="recap-download"
            className="text-xs underline underline-offset-2"
            href={audioUrl(burrowId, recap.id)}
            download={`${script?.title ?? "recap"}.mp3`}
          >
            Download
          </a>
        ) : (
          <span className="db-hint">
            {recap.state === "synthesizing"
              ? "Recording the voices…"
              : "Audio is missing. Generate it again."}
          </span>
        )}
        {!liveDetail && (
          <Button
            data-testid={`recap-delete-${recap.id}`}
            size="xs"
            variant="destructive"
            onClick={onDelete}
          >
            Delete
          </Button>
        )}
      </div>
    </Card>
  );
}

function EarlierRecaps({
  recaps,
  onSelect,
  onDelete,
}: {
  recaps: Recap[];
  onSelect: (recapId: string) => void;
  onDelete: (recapId: string) => void;
}) {
  return (
    <section className="space-y-2">
      <h3 className="text-[11px] font-semibold uppercase text-muted-foreground">
        Earlier recaps · {recaps.length}
      </h3>
      {recaps.map((recap) => (
        <Card key={recap.id} className="p-2">
          <div className="flex items-center gap-2">
            <Button
              data-testid={`recap-row-${recap.id}`}
              size="xs"
              variant="ghost"
              className="min-w-0 flex-1 justify-start"
              onClick={() => onSelect(recap.id)}
            >
              <span className="truncate">▶ {recap.title ?? "Recap"}</span>
            </Button>
            <span className="db-hint shrink-0">{ago(recap.createdAt)}</span>
            <Button
              data-testid={`recap-delete-${recap.id}`}
              size="xs"
              variant="destructive"
              aria-label="Delete recap"
              onClick={() => onDelete(recap.id)}
            >
              Delete
            </Button>
          </div>
        </Card>
      ))}
    </section>
  );
}

export function RecapSheet({
  burrowId,
  initialRecapId,
  onClose,
}: {
  burrowId: string;
  initialRecapId?: string;
  onClose: () => void;
}) {
  const { recaps, job, error, loadError, create, retry, remove } = useRecaps(burrowId);
  const [selectedId, setSelectedId] = useState(initialRecapId ?? "");
  const [script, setScript] = useState<RecapScript | null>(null);

  const selected = recaps.find((recap) => recap.id === selectedId) ?? recaps[0] ?? null;
  const selectedIdResolved = selected?.id;
  const hasLiveJob = job !== null && job.state !== "failed" && job.state !== "ready";
  const liveJobIsSelected = hasLiveJob && job.recapId === selected?.id;
  const liveScriptReady = liveJobIsSelected && script !== null;
  const showProgressCard = hasLiveJob && !liveScriptReady;
  const showCurrentCard =
    selected !== null && selected.state !== "failed" && !(liveJobIsSelected && !script);
  const earlier = recaps.filter((recap) => recap.id !== selected?.id);
  // A failed job carries the live reason; a reload reads the stored one instead.
  // While a live job owns this row, the stored error is stale and stays hidden.
  const shownError =
    (job?.state === "failed" && job.recapId === selected?.id ? job.detail : "") ||
    error ||
    (hasLiveJob && job.recapId === selected?.id ? "" : selected?.error) ||
    "";
  const failedRecapId =
    job?.state === "failed" && job.recapId === selected?.id
      ? job.recapId
      : selected?.state === "failed"
        ? selected.id
        : null;

  // The list carries state only; the transcript comes from the row itself.
  useEffect(() => {
    if (!selectedIdResolved) {
      setScript(null);
      return;
    }
    let active = true;
    void apiFetch(`/api/burrows/${burrowId}/recaps/${selectedIdResolved}`).then(
      async (response) => {
        if (!response.ok || !active) return;
        const payload = (await response.json()) as { recap: { script?: RecapScript } };
        if (active) setScript(payload.recap.script ?? null);
      },
    );
    return () => {
      active = false;
    };
  }, [burrowId, selectedIdResolved, selected?.state]);

  return (
    <Sheet open onOpenChange={(nextOpen) => !nextOpen && onClose()}>
      <SheetContent
        data-testid="recaps"
        aria-describedby={undefined}
        aria-label="Recaps"
        onDismiss={onClose}
      >
        <header className="db-sheet-head">
          <SheetTitle className="text-sm font-semibold">Recaps</SheetTitle>
          <div className="flex items-center gap-1">
            {selected && (
              <Button
                data-testid="recap-create"
                size="xs"
                variant="outline"
                disabled={hasLiveJob}
                onClick={() => void create()}
              >
                Generate again
              </Button>
            )}
            <SheetClose asChild>
              <Button aria-label="Close recaps" data-testid="close-recaps" size="xs" variant="ghost">
                ×
              </Button>
            </SheetClose>
          </div>
        </header>

        <div className="db-sheet-body space-y-3">
          <p className="db-hint">
            Each generation reads the whole burrow and adds a new recap. Nothing is replaced.
          </p>

          {!hasLiveJob && !selected && (
            <Card data-testid="recap-start-card" className="gap-2 p-3">
              <p className="text-xs text-muted-foreground">
                Catch up reads the whole burrow, connects the branches, and saves a new audio
                recap. It can take a few minutes; you can keep working.
              </p>
              <Button data-testid="recap-start" size="sm" onClick={() => void create()}>
                Start catch up
              </Button>
            </Card>
          )}

          {shownError && (
            <div
              data-testid="recap-error"
              role="alert"
              className="rounded-md border border-destructive/40 bg-destructive/5 p-2 text-xs text-destructive"
            >
              <p className="font-medium">Couldn’t make this recap</p>
              <p className="mt-1 break-words">{shownError}</p>
              {!hasLiveJob && (
                <Button
                  data-testid="recap-retry"
                  size="xs"
                  variant="outline"
                  className="mt-2"
                  onClick={() => void (failedRecapId ? retry(failedRecapId) : create())}
                >
                  Try again
                </Button>
              )}
            </div>
          )}

          {loadError && (
            <div
              data-testid="recap-load-error"
              role="alert"
              className="rounded-md border border-destructive/40 bg-destructive/5 p-2 text-xs text-destructive"
            >
              <p className="font-medium">Couldn’t load your recaps</p>
              <p className="mt-1 break-words">{loadError}</p>
            </div>
          )}

          {showProgressCard && (
            <Card className="gap-2 p-3">
              <p className="text-xs font-medium">Recapping this burrow</p>
              <ProgressLine detail={job.detail} />
              <DraftSkeleton />
            </Card>
          )}

          {showCurrentCard && selected && (
            <CurrentRecapCard
              burrowId={burrowId}
              recap={selected}
              script={script}
              liveDetail={liveJobIsSelected ? job.detail : null}
              onDelete={() => void remove(selected.id)}
            />
          )}

          {earlier.length > 0 && (
            <EarlierRecaps
              recaps={earlier}
              onSelect={setSelectedId}
              onDelete={(recapId) => void remove(recapId)}
            />
          )}

          {script && (
            <Card className="p-3">
              <Transcript script={script} />
            </Card>
          )}

        </div>
      </SheetContent>
    </Sheet>
  );
}
