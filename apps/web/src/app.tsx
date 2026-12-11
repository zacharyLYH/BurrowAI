import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { titleFromAsk } from "@burrowai/types";
import { useReactFlow } from "@xyflow/react";
import { apiFetch, errorText, onAuthExpired, type Session } from "@/lib/api";
import { AuthScreen } from "@/components/auth-screen";
import { BurrowSidebar } from "@/components/burrow-sidebar";
import { CatchUpDialog, type CatchUpStage } from "@/components/catch-up-dialog";
import { Landing } from "@/components/landing";
import { AskPopover, SelectionAsk } from "@/components/ask-popover";
import { Canvas } from "@/components/canvas";
import { Lightbox } from "@/components/markdown";
import type { CardActions } from "@/components/node-card";
import { NewBurrowDialog } from "@/components/new-burrow-dialog";
import { EmptyCanvas, Shortcuts } from "@/components/overlays";
import { Palette } from "@/components/palette";
import { PushPrompt, usePush } from "@/components/push";
import { RecapSheet } from "@/components/recap-sheet";
import { SettingsSheet } from "@/components/settings-sheet";
import { SidebarInset, SidebarProvider } from "@/components/ui/sidebar";
import { Toolbar } from "@/components/toolbar";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Toaster, toast } from "@/components/ui/sonner";
import { cardMarkdown } from "@/lib/copy";
import { exportBurrowHtml } from "@/lib/export";
import { haptics } from "@/lib/haptics";
import { CARD_HEIGHT, CARD_WIDTH } from "@/lib/layout";
import { removePush } from "@/lib/push";
import { loadSettings, presetsFor, resetSettings, toggleTheme, useSettings } from "@/lib/settings";
import { usePassageSelection } from "@/lib/use-passage";
import { useShortcuts } from "@/lib/use-shortcuts";
import { useBurrow } from "@/lib/use-burrow";
import { recallBurrow, rememberBurrow, useBurrows } from "@/lib/use-burrows";
import { ask as askApi } from "@/lib/stream";

const FIT_VIEW_OPTIONS = { padding: 0.12, duration: 250 };
const DUPLICATE_TITLE = "A burrow with that title already exists";
type OverlayName = "palette" | "settings" | "shortcuts";

function Notice({ children }: { children: ReactNode }) {
  return (
    <div className="flex h-dvh items-center justify-center gap-2 p-6 text-center text-sm text-muted-foreground">
      {children}
    </div>
  );
}

function LoadFailureNotice({
  failureMessage,
  onRetryLoad,
}: {
  failureMessage: string;
  onRetryLoad: () => void;
}) {
  return (
    <Notice>
      {failureMessage}
      <Button size="sm" variant="outline" onClick={onRetryLoad}>
        Retry
      </Button>
    </Notice>
  );
}

const readLocationPath = () => window.location.pathname;

// The account check is the gate's one async dependency: a 401 is signed out, a
// failed read is unknown, and only the auth server may decide between them.
function useAccountSession() {
  const [accountSession, setAccountSession] = useState<Session | null>();
  const [accountCheckAttempt, setAccountCheckAttempt] = useState(0);
  const [isAccountCheckFailed, setIsAccountCheckFailed] = useState(false);

  useEffect(() => {
    let stillMounted = true;
    const unsubscribeAuthExpired = onAuthExpired(() => {
      void removePush();
      resetSettings();
      if (stillMounted) setAccountSession(null);
    });
    setIsAccountCheckFailed(false);
    void apiFetch("/api/auth/me")
      .then(async (accountResponse) => {
        if (!stillMounted) return;
        if (accountResponse.status === 401) {
          setAccountSession(null);
          return;
        }
        if (!accountResponse.ok) throw new Error(`HTTP ${accountResponse.status}`);
        setAccountSession((await accountResponse.json()) as Session);
      })
      .catch(() => stillMounted && setIsAccountCheckFailed(true));
    return () => {
      stillMounted = false;
      unsubscribeAuthExpired();
    };
  }, [accountCheckAttempt]);

  return {
    accountSession,
    setAccountSession,
    isAccountCheckFailed,
    retryAccountCheck: () => setAccountCheckAttempt((attempt) => attempt + 1),
  };
}

function ModelPromptDialog({
  isOpen,
  onDismiss,
  onOpenSettings,
}: {
  isOpen: boolean;
  onDismiss: () => void;
  onOpenSettings: () => void;
}) {
  return (
    <Dialog open={isOpen} onOpenChange={(nextOpen) => !nextOpen && onDismiss()}>
      <DialogContent
        data-testid="model-prompt"
        aria-describedby={undefined}
        className="top-1/2 w-[420px] -translate-y-1/2 p-4"
      >
        <DialogTitle className="text-sm font-semibold">Add a model to start asking</DialogTitle>
        <p className="mt-1 text-xs text-muted-foreground">
          Model is required to ask; Search is optional. You can keep browsing without one.
        </p>
        <div className="mt-4 flex justify-end gap-2">
          <Button data-testid="model-prompt-dismiss" size="sm" variant="ghost" onClick={onDismiss}>
            Not now
          </Button>
          <Button
            data-testid="model-prompt-open"
            size="sm"
            onClick={() => {
              onDismiss();
              onOpenSettings();
            }}
          >
            Open settings
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

// The run's first event carries the stored row. Read that id, then let go of
// the stream: the canvas loads the burrow and reattaches to the same run.
async function firstCardOfNewAsk(
  burrowId: string,
  questionText: string,
  predictionText?: string,
  uploadFiles?: File[],
): Promise<{ cardId: string; failure: string }> {
  const firstAskController = new AbortController();
  let failure = "";
  const cardId = await new Promise<string>((resolveCardId) => {
    void askApi(
      {
        parentId: null,
        burrowId,
        origin: { question: questionText },
        prediction: predictionText,
        files: uploadFiles,
      },
      firstAskController.signal,
      (streamEvent) => {
        if (streamEvent.type !== "node.pending") return;
        firstAskController.abort();
        resolveCardId(streamEvent.nodeId);
      },
    )
      .catch((askCause) => {
        failure = errorText(askCause);
      })
      .finally(() => resolveCardId(""));
  });
  return { cardId, failure };
}

function OfflineNotice() {
  const [isOnline, setIsOnline] = useState(navigator.onLine);
  useEffect(() => {
    const syncOnlineState = () => setIsOnline(navigator.onLine);
    window.addEventListener("online", syncOnlineState);
    window.addEventListener("offline", syncOnlineState);
    return () => {
      window.removeEventListener("online", syncOnlineState);
      window.removeEventListener("offline", syncOnlineState);
    };
  }, []);
  return isOnline ? null : (
    <div
      data-testid="offline-notice"
      className="db-bottom-overlay fixed left-1/2 z-50 -translate-x-1/2 rounded-md bg-foreground px-3 py-2 text-xs text-background shadow-lg"
    >
      You’re offline. Signing in, loading burrows, asking questions, and notifications all
      need a connection. Nothing was queued.
    </div>
  );
}

export function AuthGate() {
  const { accountSession, setAccountSession, isAccountCheckFailed, retryAccountCheck } =
    useAccountSession();
  const [signInNotice, setSignInNotice] = useState("");
  const [currentPath, setCurrentPath] = useState(readLocationPath);
  const [signInQueryString] = useState(() => window.location.search);

  const goToPath = useCallback((pathWithQuery: string) => {
    const targetUrl = new URL(pathWithQuery, window.location.origin);
    if (
      window.location.pathname + window.location.search !==
      targetUrl.pathname + targetUrl.search
    ) {
      window.history.pushState({}, "", targetUrl.pathname + targetUrl.search);
    }
    setCurrentPath(targetUrl.pathname);
  }, []);

  useEffect(() => {
    const syncPathFromHistory = () => setCurrentPath(readLocationPath());
    window.addEventListener("popstate", syncPathFromHistory);
    return () => window.removeEventListener("popstate", syncPathFromHistory);
  }, []);

  // The landing page is public and never redirects. The workspace sends signed-out
  // visitors to sign in, and a signed-in visitor on sign-in goes to the workspace.
  useEffect(() => {
    if (accountSession === undefined) return;
    if (accountSession && currentPath === "/sign-in") goToPath("/app");
    if (!accountSession && currentPath !== "/" && currentPath !== "/sign-in") goToPath("/sign-in");
  }, [accountSession, currentPath, goToPath]);

  if (currentPath === "/") return <Landing signedIn={Boolean(accountSession)} />;
  if (isAccountCheckFailed && accountSession === undefined) {
    return (
      <LoadFailureNotice
        failureMessage="Couldn't check your account."
        onRetryLoad={retryAccountCheck}
      />
    );
  }
  if (accountSession === undefined) return <Notice>Loading account…</Notice>;
  if (accountSession === null) {
    return (
      <AuthScreen
        notice={signInNotice}
        onSession={(signedInSession) => {
          void removePush();
          setSignInNotice("");
          setAccountSession(signedInSession);
          goToPath(`/app${signInQueryString}`);
        }}
      />
    );
  }
  if (currentPath === "/sign-in") return <Notice>Opening your burrows…</Notice>;

  return (
    <App
      session={accountSession}
      onSignOut={(noticeMessage = "") => {
        // Delete the server row before logout clears the cookie.
        void removePush().finally(() => fetch("/api/auth/logout", { method: "POST" }));
        resetSettings();
        setSignInNotice(noticeMessage);
        setAccountSession(null);
        goToPath("/sign-in");
      }}
    />
  );
}

export function App({
  session,
  onSignOut,
}: {
  session: Session;
  onSignOut: (noticeMessage?: string) => void;
}) {
  const {
    burrows: burrowList,
    loading: burrowsAreLoading,
    loadError: burrowListError,
    reload: reloadBurrowList,
    create: createBurrow,
    rename: renameBurrow,
    retitle: retitleBurrow,
    remove: deleteBurrow,
  } = useBurrows();
  // A completion notification links its burrow and card; a recap notification
  // links its recap row. The card link is spent once that burrow has opened, so
  // later visits keep their own camera.
  const [deepLinkTarget, setDeepLinkTarget] = useState(() => {
    const query = new URLSearchParams(window.location.search);
    return {
      burrowId: query.get("burrow"),
      nodeId: query.get("node"),
      recapId: query.get("recap"),
    };
  });
  const [selectedBurrowId, setSelectedBurrowId] = useState(
    () => deepLinkTarget.burrowId ?? recallBurrow(session.user.id),
  );
  const [createdCard, setCreatedCard] = useState<{ burrowId: string; nodeId: string } | null>(
    null,
  );
  const [newBurrowDialogOpen, setNewBurrowDialogOpen] = useState(false);
  const [recapBurrowId, setRecapBurrowId] = useState<string | null>(() =>
    deepLinkTarget.recapId ? deepLinkTarget.burrowId : null,
  );
  const [isModelConfigured, setIsModelConfigured] = useState<boolean>();
  const [isSpeechConfigured, setIsSpeechConfigured] = useState<boolean>();
  const [modelPromptDismissed, setModelPromptDismissed] = useState(false);

  useEffect(() => {
    void loadSettings().then((providerAvailability) => {
      setIsModelConfigured(providerAvailability?.model);
      setIsSpeechConfigured(providerAvailability?.tts);
    });
  }, []);

  // Signed-in chrome is anchored to the layout viewport; the document itself
  // must never scroll, and the shell must follow the visible viewport when iOS
  // pans or shrinks it for the keyboard.
  useEffect(() => {
    const rootElement = document.documentElement;
    const viewport = window.visualViewport;
    rootElement.classList.add("db-app-locked");
    const syncViewport = () => {
      if (!viewport) return;
      rootElement.style.setProperty("--db-vv-top", `${viewport.offsetTop}px`);
      rootElement.style.setProperty("--db-vv-left", `${viewport.offsetLeft}px`);
      rootElement.style.setProperty("--db-vv-width", `${viewport.width}px`);
      rootElement.style.setProperty("--db-vv-height", `${viewport.height}px`);
    };
    syncViewport();
    viewport?.addEventListener("resize", syncViewport);
    viewport?.addEventListener("scroll", syncViewport);
    window.addEventListener("orientationchange", syncViewport);
    return () => {
      rootElement.classList.remove("db-app-locked");
      rootElement.style.removeProperty("--db-vv-top");
      rootElement.style.removeProperty("--db-vv-left");
      rootElement.style.removeProperty("--db-vv-width");
      rootElement.style.removeProperty("--db-vv-height");
      viewport?.removeEventListener("resize", syncViewport);
      viewport?.removeEventListener("scroll", syncViewport);
      window.removeEventListener("orientationchange", syncViewport);
    };
  }, []);

  // The stored id wins when it still exists; otherwise the account's first
  // burrow. Selecting writes the id for this user on this device only.
  const selectedBurrow = useMemo(
    () =>
      burrowList.find((burrow) => burrow.id === selectedBurrowId) ??
      burrowList.find((burrow) => burrow.id === session.burrowId) ??
      burrowList[0] ??
      null,
    [burrowList, selectedBurrowId, session.burrowId],
  );

  // The linked burrow is about to render the target card; from here on the
  // stored camera owns the view.
  useEffect(() => {
    if (deepLinkTarget.burrowId !== selectedBurrow?.id) return;
    setDeepLinkTarget({ burrowId: null, nodeId: null, recapId: null });
  }, [deepLinkTarget.burrowId, selectedBurrow?.id]);

  const selectBurrow = useCallback(
    (burrowId: string) => {
      setCreatedCard(null);
      setSelectedBurrowId(burrowId);
      rememberBurrow(session.user.id, burrowId);
      // A link chooses the entry; a deliberate pick replaces it.
      window.history.replaceState({}, "", window.location.pathname);
    },
    [session.user.id],
  );

  // The list owns the selection, so deleting the open burrow hands the canvas to
  // the next one. An account left with nothing gets a fresh empty burrow.
  const deleteBurrowAndSelectNext = async (burrowId: string): Promise<string | null> => {
    const deleteError = await deleteBurrow(burrowId);
    if (deleteError || burrowId !== selectedBurrow?.id) return deleteError;
    const nextBurrow = burrowList.find((burrow) => burrow.id !== burrowId);
    if (nextBurrow) {
      selectBurrow(nextBurrow.id);
      return null;
    }
    const createResult = await createBurrow("New burrow");
    if ("error" in createResult) return createResult.error;
    selectBurrow(createResult.burrow.id);
    return null;
  };

  // A new burrow starts with its first question. The row is stored by the first
  // pending event; the canvas then loads it and attaches to the same run.
  const startNewBurrow = async (
    questionText: string,
    predictionText: string | undefined,
    uploadFiles: File[] | undefined,
    titles: string[],
  ) => {
    let createResult = await createBurrow(titles[0]);
    for (
      let attempt = 1;
      attempt < titles.length &&
      "error" in createResult &&
      createResult.error === DUPLICATE_TITLE;
      attempt++
    ) {
      createResult = await createBurrow(titles[attempt]);
    }
    if ("error" in createResult) return createResult.error;
    const newBurrowId = createResult.burrow.id;
    const { cardId: firstCardId, failure: firstAskFailure } = await firstCardOfNewAsk(
      newBurrowId,
      questionText,
      predictionText,
      uploadFiles,
    );
    if (!firstCardId) {
      // The burrow exists but is empty; say why the first card never started.
      toast.error(
        firstAskFailure
          ? `The burrow was created, but its first card could not start: ${firstAskFailure}`
          : "The burrow was created, but its first card could not start.",
      );
      return null;
    }
    // Select first, so the new card's focus is the latest intent.
    selectBurrow(newBurrowId);
    setCreatedCard({ burrowId: newBurrowId, nodeId: firstCardId });
    return null;
  };

  const startBurrowWithQuestion = (
    questionText: string,
    predictionText?: string,
    uploadFiles?: File[],
  ) =>
    startNewBurrow(questionText, predictionText, uploadFiles, [
      titleFromAsk(questionText) || "New burrow",
    ]);

  // Only a Surprise me title is suffixed: the user did not type it, and a
  // repeated Wikipedia topic should not fail the start.
  const startSurpriseBurrow = (questionText: string) => {
    const title = titleFromAsk(questionText) || "New burrow";
    return startNewBurrow(questionText, undefined, undefined, [
      title,
      `${title} (2)`,
      `${title} (3)`,
    ]);
  };

  if (burrowsAreLoading) return <Notice>Loading burrows…</Notice>;
  if (burrowListError) {
    return <LoadFailureNotice failureMessage="Couldn't load burrows." onRetryLoad={reloadBurrowList} />;
  }
  if (!selectedBurrow) return <Notice>No burrows yet.</Notice>;

  // One focus target per mount: the card just created, else a deep-linked card.
  const focusTarget = createdCard?.burrowId === selectedBurrow.id ? createdCard : deepLinkTarget;

  return (
    <div data-testid="app" className="db-app-shell">
      <OfflineNotice />
      <SidebarProvider>
        <BurrowSidebar
          burrows={burrowList}
          selectedBurrowId={selectedBurrow.id}
          selectedBurrowTitle={selectedBurrow.title}
          onSelectBurrow={selectBurrow}
          onCreateBurrow={() => setNewBurrowDialogOpen(true)}
          onRenameBurrow={renameBurrow}
          onDeleteBurrow={deleteBurrowAndSelectNext}
        />
        <SidebarInset>
          <Workspace
            key={selectedBurrow.id}
            session={session}
            openBurrowId={selectedBurrow.id}
            burrowTitle={selectedBurrow.title}
            onRootTitle={retitleBurrow}
            onNewBurrow={() => setNewBurrowDialogOpen(true)}
            onSignOut={onSignOut}
            shouldPromptForModel={isModelConfigured === false && !modelPromptDismissed}
            onDismissModelPrompt={() => setModelPromptDismissed(true)}
            onModelSaved={() => setIsModelConfigured(true)}
            hasSpeech={isSpeechConfigured}
            onCatchUp={() => setRecapBurrowId(selectedBurrow.id)}
            onSpeechSaved={() => setIsSpeechConfigured(true)}
            initialFocusCardId={
              focusTarget.burrowId === selectedBurrow.id ? focusTarget.nodeId : null
            }
          />
        </SidebarInset>
        {recapBurrowId && (
          <RecapSheet
            key={recapBurrowId}
            burrowId={recapBurrowId}
            initialRecapId={deepLinkTarget.recapId ?? undefined}
            onClose={() => setRecapBurrowId(null)}
          />
        )}
        <NewBurrowDialog
          open={newBurrowDialogOpen}
          onOpenChange={setNewBurrowDialogOpen}
          onCreate={startBurrowWithQuestion}
          onSurprise={startSurpriseBurrow}
        />
        <Toaster />
      </SidebarProvider>
    </div>
  );
}

function Workspace({
  session,
  openBurrowId,
  burrowTitle,
  onRootTitle,
  onNewBurrow,
  onSignOut,
  shouldPromptForModel,
  onDismissModelPrompt,
  onModelSaved,
  hasSpeech,
  onCatchUp,
  onSpeechSaved,
  initialFocusCardId,
}: {
  session: Session;
  openBurrowId: string;
  burrowTitle: string;
  onRootTitle: (burrowId: string, title: string) => void;
  onNewBurrow: () => void;
  onSignOut: (noticeMessage?: string) => void;
  shouldPromptForModel: boolean;
  onDismissModelPrompt: () => void;
  onModelSaved: () => void;
  hasSpeech?: boolean;
  onCatchUp: () => void;
  onSpeechSaved: () => void;
  initialFocusCardId: string | null;
}) {
  const burrowState = useBurrow(
    openBurrowId,
    initialFocusCardId,
    (failureMessage) => toast.error(failureMessage),
    onRootTitle,
  );
  const userSettings = useSettings();
  const pushController = usePush();
  const { fitView, setCenter } = useReactFlow();

  // One overlay at a time; settings carries the section it should reveal.
  const [overlay, setOverlay] = useState<{ name: OverlayName; section?: string } | null>(null);
  const [catchUpStage, setCatchUpStage] = useState<CatchUpStage>("closed");
  const closeOverlay = () => setOverlay(null);
  const openSettingsOverlay = (section?: string) => setOverlay({ name: "settings", section });
  // Catch up opens its sidebar; only a confirmed missing voice detours.
  const requestCatchUp = () =>
    hasSpeech === false ? setCatchUpStage("speech") : onCatchUp();
  const toggleOverlay = (overlayName: OverlayName) =>
    setOverlay((current) => (current?.name === overlayName ? null : { name: overlayName }));

  const cardsById = useMemo(
    () => new Map(burrowState.nodes.map((cardNode) => [cardNode.id, cardNode])),
    [burrowState.nodes],
  );
  const { pendingPassage, openPassageAsk, dismissPassage } = usePassageSelection();

  // The server owns the camera: the canvas starts at the stored viewport and
  // every later move writes back. Writes stay off until React Flow is ready.
  const [isCanvasReady, setIsCanvasReady] = useState(false);

  // Nodes carry a seed size, so the camera can center before measurement.
  const centerOnCard = useCallback(
    (cardId: string, animationDuration = 300) => {
      const cardPosition = cardsById.get(cardId)?.position;
      if (!cardPosition) return;
      void setCenter(cardPosition.x + CARD_WIDTH / 2, cardPosition.y + CARD_HEIGHT / 2, {
        zoom: 0.9,
        duration: animationDuration,
      });
    },
    [cardsById, setCenter],
  );

  // One focus target for every card this client creates: the first card of a
  // new burrow and every later branch take the same path. Opening a burrow
  // reads its stored camera instead, because nothing requested focus.
  const { focusId: cardToFocusId, clearFocus: consumeFocus } = burrowState;
  useEffect(() => {
    // setCenter is a no-op until React Flow has sized the pane.
    if (!isCanvasReady || !cardToFocusId || !cardsById.has(cardToFocusId)) return;
    centerOnCard(cardToFocusId, 0);
    consumeFocus();
  }, [isCanvasReady, cardToFocusId, cardsById, centerOnCard, consumeFocus]);

  const cardActions: CardActions = {
    onFollowUp: burrowState.followUp,
    onRetry: burrowState.retry,
    onStop: burrowState.stop,
    onRename: (cardId, nextTitle) => void burrowState.rename(cardId, nextTitle),
    onDelete: async (cardId) => {
      const removedCardIds = await burrowState.remove(cardId);
      if (!removedCardIds) return;
      toast(
        removedCardIds.length > 1
          ? `Branch deleted · ${removedCardIds.length} cards`
          : "Card deleted",
        {
          duration: 8000,
          action: { label: "Undo", onClick: () => void burrowState.restore(cardId) },
        },
      );
    },
    onCopyCard: (cardId) => {
      const cardNode = cardsById.get(cardId);
      if (cardNode)
        void navigator.clipboard.writeText(cardMarkdown(cardNode)).then(() => {
          haptics.success();
          toast("Card copied", { duration: 2000 });
        });
    },
    onResize: burrowState.resizeNode,
    onTogglePin: burrowState.togglePin,
  };

  const downloadBurrowHtml = () => exportBurrowHtml(burrowTitle);

  useShortcuts({
    palette: () => toggleOverlay("palette"),
    help: () => toggleOverlay("shortcuts"),
    escape: () => {
      closeOverlay();
      dismissPassage();
    },
  });

  if (burrowState.loading) return <Notice>Loading burrow…</Notice>;
  if (burrowState.loadError) {
    return (
      <LoadFailureNotice failureMessage="Couldn't load the burrow." onRetryLoad={burrowState.reload} />
    );
  }

  return (
    <div data-testid="workspace" className="relative h-full w-full">
      {burrowState.nodes.length === 0 ? (
        <EmptyCanvas onCreateBurrow={onNewBurrow} />
      ) : (
        <Canvas
          nodes={burrowState.nodes}
          presets={presetsFor(userSettings, "followUp")}
          actions={cardActions}
          onMove={burrowState.moveNode}
          onCameraMove={burrowState.trackViewport}
          onMoveEnd={(nextViewport) => {
            if (isCanvasReady) burrowState.saveViewport(nextViewport);
          }}
          viewport={burrowState.viewport}
          onReady={() => setIsCanvasReady(true)}
        />
      )}

      <Toolbar
        onFit={() => void fitView(FIT_VIEW_OPTIONS)}
        onNew={onNewBurrow}
        onSettings={() => openSettingsOverlay()}
        onPalette={() => toggleOverlay("palette")}
        onCatchUp={requestCatchUp}
      />

      <CatchUpDialog
        stage={catchUpStage}
        onClose={() => setCatchUpStage("closed")}
        onOpenSpeechSettings={() => {
          setCatchUpStage("closed");
          openSettingsOverlay("providers");
        }}
      />

      <ModelPromptDialog
        isOpen={shouldPromptForModel}
        onDismiss={onDismissModelPrompt}
        onOpenSettings={() => openSettingsOverlay()}
      />

      {pendingPassage?.step === "confirm" && (
        <SelectionAsk
          placementStyle={{ left: pendingPassage.pillLeft, top: pendingPassage.pillTop }}
          onConfirmAsk={openPassageAsk}
        />
      )}

      {pendingPassage?.step === "ask" && (
        <AskPopover
          quotedPassage={pendingPassage.quotedText}
          presets={presetsFor(userSettings, "selection")}
          placementStyle={{
            left: pendingPassage.popoverLeft,
            top: pendingPassage.popoverTop,
          }}
          onSubmitAsk={(questionText, chosenPreset, predictionText) => {
            burrowState.ask(
              pendingPassage.sourceCardId,
              { question: questionText, preset: chosenPreset, selectedText: pendingPassage.quotedText },
              predictionText,
            );
            dismissPassage();
          }}
          onDismissPopover={dismissPassage}
        />
      )}

      <Palette
        open={overlay?.name === "palette"}
        nodes={burrowState.nodes}
        onClose={closeOverlay}
        onJump={centerOnCard}
        commands={[
          { label: "Fit to screen", run: () => void fitView(FIT_VIEW_OPTIONS) },
          { label: "Toggle theme", run: toggleTheme },
          { label: "Open settings", run: openSettingsOverlay },
          { label: "Export as HTML", run: downloadBurrowHtml },
        ]}
      />

      <PushPrompt push={pushController} userId={session.user.id} />

      <SettingsSheet
        open={overlay?.name === "settings"}
        onClose={closeOverlay}
        initialSection={overlay?.section}
        user={session.user}
        onSignOut={onSignOut}
        onModelSaved={onModelSaved}
        onSpeechSaved={onSpeechSaved}
        onExport={downloadBurrowHtml}
        canExport={burrowState.nodes.length > 0}
        push={pushController}
      />
      <Shortcuts
        isOpen={overlay?.name === "shortcuts"}
        onDismiss={closeOverlay}
      />
      <Lightbox />
    </div>
  );
}
