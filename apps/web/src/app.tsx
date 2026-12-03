import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { titleFromAsk } from "@burrowai/types";
import { useReactFlow } from "@xyflow/react";
import { apiFetch, onAuthExpired, type Session } from "@/lib/api";
import { AuthScreen } from "@/components/auth-screen";
import { BurrowSidebar } from "@/components/burrow-sidebar";
import { Landing } from "@/components/landing";
import { AskPopover, SelectionAsk } from "@/components/ask-popover";
import { Canvas } from "@/components/canvas";
import { Lightbox } from "@/components/markdown";
import type { CardActions } from "@/components/node-card";
import { NewBurrowDialog } from "@/components/new-burrow-dialog";
import { EmptyCanvas, Shortcuts } from "@/components/overlays";
import { Palette } from "@/components/palette";
import { PushPrompt, usePush } from "@/components/push";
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

const FIT = { padding: 0.12, duration: 250 };
type Overlay = "palette" | "settings" | "shortcuts";

function Notice({ children }: { children: ReactNode }) {
  return (
    <div className="flex h-dvh items-center justify-center gap-2 p-6 text-center text-sm text-muted-foreground">
      {children}
    </div>
  );
}

const readPath = () => window.location.pathname;

function OfflineNotice() {
  const [online, setOnline] = useState(navigator.onLine);
  useEffect(() => {
    const sync = () => setOnline(navigator.onLine);
    window.addEventListener("online", sync);
    window.addEventListener("offline", sync);
    return () => {
      window.removeEventListener("online", sync);
      window.removeEventListener("offline", sync);
    };
  }, []);
  return online ? null : (
    <div
      data-testid="offline-notice"
      className="db-bottom-overlay fixed left-1/2 z-50 -translate-x-1/2 rounded-md bg-foreground px-3 py-2 text-xs text-background shadow-lg"
    >
      You’re offline. Sign-in, burrow loading, asks and completion notifications need a connection; nothing was queued.
    </div>
  );
}

export function AuthGate() {
  const [session, setSession] = useState<Session | null>();
  const [notice, setNotice] = useState("");
  const [path, setPath] = useState(readPath);
  const [signInSearch] = useState(() => window.location.search);

  const navigate = useCallback((url: string) => {
    const target = new URL(url, window.location.origin);
    if (window.location.pathname + window.location.search !== target.pathname + target.search) {
      window.history.pushState({}, "", target.pathname + target.search);
    }
    setPath(target.pathname);
  }, []);

  useEffect(() => {
    const sync = () => setPath(readPath());
    window.addEventListener("popstate", sync);
    return () => window.removeEventListener("popstate", sync);
  }, []);

  useEffect(() => {
    let live = true;
    const expired = onAuthExpired(() => {
      void removePush();
      resetSettings();
      if (live) setSession(null);
    });
    void apiFetch("/api/auth/me")
      .then(async (response) => {
        if (!live) return;
        setSession(response.ok ? ((await response.json()) as Session) : null);
      })
      .catch(() => live && setSession(null));
    return () => {
      live = false;
      expired();
    };
  }, []);

  // The landing page is public and never redirects. The workspace sends signed-out
  // visitors to sign in, and a signed-in visitor on sign-in goes to the workspace.
  useEffect(() => {
    if (session === undefined) return;
    if (session && path === "/sign-in") navigate("/app");
    if (!session && path !== "/" && path !== "/sign-in") navigate("/sign-in");
  }, [session, path, navigate]);

  if (path === "/") return <Landing signedIn={Boolean(session)} />;
  if (session === undefined) return <Notice>Loading account…</Notice>;
  if (session === null) {
    return (
      <AuthScreen
        notice={notice}
        onSession={(session) => {
          void removePush();
          setNotice("");
          setSession(session);
          navigate(`/app${signInSearch}`);
        }}
      />
    );
  }
  if (path === "/sign-in") return <Notice>Opening workspace…</Notice>;

  return (
    <App
      session={session}
      onSignOut={(message = "") => {
        // Delete the server row before logout clears the cookie.
        void removePush().finally(() => fetch("/api/auth/logout", { method: "POST" }));
        resetSettings();
        setNotice(message);
        setSession(null);
        navigate("/sign-in");
      }}
    />
  );
}

export function App({
  session,
  onSignOut,
}: {
  session: Session;
  onSignOut: (notice?: string) => void;
}) {
  const { burrows, loading, loadError, reload, create, rename, remove } = useBurrows();
  const [deepLink] = useState(() => {
    const query = new URLSearchParams(window.location.search);
    return { burrowId: query.get("burrow"), nodeId: query.get("node") };
  });
  const [selectedId, setSelectedId] = useState(
    () => deepLink.burrowId ?? recallBurrow(session.user.id),
  );
  const [created, setCreated] = useState<{ burrowId: string; nodeId: string } | null>(null);
  const [newOpen, setNewOpen] = useState(false);
  const [modelConfigured, setModelConfigured] = useState<boolean>();
  const [promptDismissed, setPromptDismissed] = useState(false);

  // One provider-status read per app load, shared with the settings prompt.
  useEffect(() => {
    void loadSettings().then((providers) => setModelConfigured(providers?.model));
  }, []);

  // The stored id wins when it still exists; otherwise the account's first
  // burrow. Selecting writes the id for this user on this device only.
  const selected = useMemo(
    () =>
      burrows.find((burrow) => burrow.id === selectedId) ??
      burrows.find((burrow) => burrow.id === session.burrowId) ??
      burrows[0] ??
      null,
    [burrows, selectedId, session.burrowId],
  );

  const select = useCallback(
    (id: string) => {
      setCreated((current) => (current?.burrowId === id ? current : null));
      setSelectedId(id);
      rememberBurrow(session.user.id, id);
      // A link chooses the entry; a deliberate pick replaces it.
      window.history.replaceState({}, "", window.location.pathname);
    },
    [session.user.id],
  );

  // The list owns the selection, so deleting the open burrow hands the canvas to
  // the next one. An account left with nothing gets a fresh empty burrow.
  const removeBurrow = async (id: string): Promise<string | null> => {
    const error = await remove(id);
    if (error || id !== selected?.id) return error;
    const next = burrows.find((burrow) => burrow.id !== id);
    if (next) {
      select(next.id);
      return null;
    }
    const result = await create("New burrow");
    if ("burrow" in result) select(result.burrow.id);
    return null;
  };

  // A new burrow starts with its first question. The row is stored by the first
  // pending event; the canvas then loads it and attaches to the same run.
  const startBurrow = async (question: string, prediction?: string, files?: File[]) => {
    const result = await create(titleFromAsk(question) || "New burrow");
    if ("error" in result) return result.error;
    const burrowId = result.burrow.id;
    const controller = new AbortController();
    const nodeId = await new Promise<string>((resolve) => {
      void askApi(
        { parentId: null, burrowId, origin: { question }, prediction, files },
        controller.signal,
        (event) => {
          if (event.type !== "node.pending") return;
          controller.abort();
          resolve(event.nodeId);
        },
      )
        .catch(() => undefined)
        .finally(() => resolve(""));
    });
    if (!nodeId) {
      toast.error("The burrow was created, but its first answer could not start.");
      return null;
    }
    setCreated({ burrowId, nodeId });
    select(burrowId);
    return null;
  };

  if (loading) return <Notice>Loading burrows…</Notice>;
  if (loadError) {
    return (
      <Notice>
        Couldn&apos;t load burrows.
        <Button size="sm" variant="outline" onClick={reload}>
          Retry
        </Button>
      </Notice>
    );
  }
  if (!selected) return <Notice>No burrows yet.</Notice>;

  // One focus target per mount: the card just created, else a deep-linked card.
  const focus = created?.burrowId === selected.id ? created : deepLink;

  return (
    <div data-testid="app" className="h-dvh w-full overflow-hidden">
      <OfflineNotice />
      <SidebarProvider>
        <BurrowSidebar
          burrows={burrows}
          selectedId={selected.id}
          selectedTitle={selected.title}
          onSelect={select}
          onNew={() => setNewOpen(true)}
          onRename={rename}
          onDelete={removeBurrow}
        />
        <SidebarInset>
          <Workspace
            key={selected.id}
            session={session}
            burrowId={selected.id}
            title={selected.title}
            onNew={() => setNewOpen(true)}
            onSignOut={onSignOut}
            showModelPrompt={modelConfigured === false && !promptDismissed}
            onDismissPrompt={() => setPromptDismissed(true)}
            onModelSaved={() => setModelConfigured(true)}
            initialFocusId={focus.burrowId === selected.id ? focus.nodeId : null}
          />
        </SidebarInset>
        <NewBurrowDialog open={newOpen} onOpenChange={setNewOpen} onCreate={startBurrow} />
        <Toaster />
      </SidebarProvider>
    </div>
  );
}

function Workspace({
  session,
  burrowId,
  title,
  onNew,
  onSignOut,
  showModelPrompt,
  onDismissPrompt,
  onModelSaved,
  initialFocusId,
}: {
  session: Session;
  burrowId: string;
  title: string;
  onNew: () => void;
  onSignOut: (notice?: string) => void;
  showModelPrompt: boolean;
  onDismissPrompt: () => void;
  onModelSaved: () => void;
  initialFocusId: string | null;
}) {
  const burrow = useBurrow(burrowId, initialFocusId, (message) => toast.error(message));
  const settings = useSettings();
  const push = usePush();
  const { fitView, setCenter } = useReactFlow();

  const [overlay, setOverlay] = useState<Overlay | null>(null);

  const byId = useMemo(() => new Map(burrow.nodes.map((node) => [node.id, node])), [burrow.nodes]);
  const { passage, askPassage, clearPassage } = usePassageSelection();

  // The server owns the camera: the canvas starts at the stored viewport and
  // every later move writes back. Writes stay off until React Flow is ready.
  const [cameraReady, setCameraReady] = useState(false);

  // Nodes carry a seed size, so the camera can center before measurement.
  const center = useCallback(
    (id: string, duration = 300) => {
      const at = byId.get(id)?.position;
      if (!at) return;
      void setCenter(at.x + CARD_WIDTH / 2, at.y + CARD_HEIGHT / 2, { zoom: 0.9, duration });
    },
    [byId, setCenter],
  );

  // One focus target for every card this client creates: the first card of a
  // new burrow and every later branch take the same path. Opening a burrow
  // reads its stored camera instead, because nothing requested focus.
  const { focusId, clearFocus } = burrow;
  useEffect(() => {
    // setCenter is a no-op until React Flow has sized the pane.
    if (!cameraReady || !focusId || !byId.has(focusId)) return;
    center(focusId, 0);
    clearFocus();
  }, [cameraReady, focusId, byId, center, clearFocus]);

  const actions: CardActions = {
    onFollowUp: burrow.followUp,
    onRetry: burrow.retry,
    onStop: burrow.stop,
    onRename: (id, title) => void burrow.rename(id, title),
    onDelete: async (id) => {
      const ids = await burrow.remove(id);
      if (!ids) return;
      toast(ids.length > 1 ? `Branch deleted · ${ids.length} cards` : "Card deleted", {
        duration: 8000,
        action: { label: "Undo", onClick: () => void burrow.restore(id) },
      });
    },
    onCopyCard: (id) => {
      const node = byId.get(id);
      if (node)
        void navigator.clipboard.writeText(cardMarkdown(node)).then(() => {
          haptics.success();
          toast("Card copied", { duration: 2000 });
        });
    },
    onSettings: () => setOverlay("settings"),
    onResize: burrow.resizeNode,
  };

  const download = () => exportBurrowHtml(title);

  useShortcuts({
    palette: () => setOverlay((open) => (open === "palette" ? null : "palette")),
    help: () => setOverlay((open) => (open === "shortcuts" ? null : "shortcuts")),
    escape: () => {
      setOverlay(null);
      clearPassage();
    },
  });

  if (burrow.loading) return <Notice>Loading burrow…</Notice>;
  if (burrow.loadError) {
    return (
      <Notice>
        Couldn&apos;t load the burrow.
        <Button size="sm" variant="outline" onClick={burrow.reload}>
          Retry
        </Button>
      </Notice>
    );
  }

  return (
    <div data-testid="workspace" className="relative h-full w-full">
      {burrow.nodes.length === 0 ? (
        <EmptyCanvas onNew={onNew} />
      ) : (
        <Canvas
          nodes={burrow.nodes}
          presets={presetsFor(settings, "followUp")}
          actions={actions}
          onMove={burrow.moveNode}
          onCameraMove={burrow.trackViewport}
          onMoveEnd={(next) => {
            if (cameraReady) burrow.saveViewport(next);
          }}
          viewport={burrow.viewport}
          onReady={() => setCameraReady(true)}
        />
      )}

      <Toolbar
        onFit={() => void fitView(FIT)}
        onNew={onNew}
        onSettings={() => setOverlay("settings")}
        onPalette={() => setOverlay("palette")}
        onShortcuts={() => setOverlay("shortcuts")}
        onExport={download}
        canExport={burrow.nodes.length > 0}
      />

      <Dialog open={showModelPrompt} onOpenChange={(next) => !next && onDismissPrompt()}>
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
            <Button data-testid="model-prompt-dismiss" size="sm" variant="ghost" onClick={onDismissPrompt}>
              Not now
            </Button>
            <Button
              data-testid="model-prompt-open"
              size="sm"
              onClick={() => {
                onDismissPrompt();
                setOverlay("settings");
              }}
            >
              Open settings
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      {passage?.stage === "confirm" && (
        <SelectionAsk style={{ left: passage.pillLeft, top: passage.pillTop }} onAsk={askPassage} />
      )}

      {passage?.stage === "ask" && (
        <AskPopover
          text={passage.text}
          presets={presetsFor(settings, "selection")}
          style={{ left: passage.popoverLeft, top: passage.popoverTop }}
          onAsk={(question, preset, prediction) => {
            burrow.ask(
              passage.sourceId,
              { question, preset, selectedText: passage.text },
              prediction,
            );
            clearPassage();
          }}
          onClose={clearPassage}
        />
      )}

      <Palette
        open={overlay === "palette"}
        nodes={burrow.nodes}
        onClose={() => setOverlay(null)}
        onJump={center}
        commands={[
          { label: "Fit to screen", run: () => void fitView(FIT) },
          { label: "Toggle theme", run: toggleTheme },
          { label: "Open settings", run: () => setOverlay("settings") },
          { label: "Export as HTML", run: download },
        ]}
      />

      <PushPrompt push={push} userId={session.user.id} />

      <SettingsSheet
        open={overlay === "settings"}
        onClose={() => setOverlay(null)}
        user={session.user}
        onSignOut={onSignOut}
        onModelSaved={onModelSaved}
        push={push}
      />
      <Shortcuts open={overlay === "shortcuts"} onClose={() => setOverlay(null)} />
      <Lightbox />
    </div>
  );
}
