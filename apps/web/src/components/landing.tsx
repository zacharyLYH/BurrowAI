import { useState, type ReactNode } from "react";
import { INSTALL_STEPS, InstallSteps } from "@/components/install";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Marquee } from "@/components/ui/marquee";
import { cn } from "@/lib/utils";

const primary =
  "inline-flex h-10 items-center justify-center rounded-md bg-primary px-4 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90";
const secondary =
  "inline-flex h-10 items-center justify-center rounded-md border bg-background px-4 text-sm font-medium transition-colors hover:bg-accent";

type Video = {
  src: string;
  poster: string;
  label: string;
  captions?: string;
  portrait?: boolean;
};

const WALKTHROUGH = {
  desktop: {
    src: "/walkthrough-desktop.webm",
    poster: "/walkthrough-desktop-poster.png",
    label: "BurrowAI desktop walkthrough",
    captions: "/walkthrough-desktop.vtt",
  },
  mobile: {
    src: "/walkthrough-mobile.webm",
    poster: "/walkthrough-mobile-poster.png",
    label: "BurrowAI mobile walkthrough",
    captions: "/walkthrough-mobile.vtt",
    portrait: true,
  },
} satisfies Record<"desktop" | "mobile", Video>;

type GuideMedia =
  | ({ kind: "video"; testId: string } & Video)
  | { kind: "image"; testId: string; src: string; alt: string };

type GuideStep = {
  title: string;
  body: string;
  media: GuideMedia;
};

const GUIDE_STEPS: GuideStep[] = [
  {
    title: "Connect your model",
    body:
      "Open Settings → Providers and add an OpenAI-compatible base URL, model name, and API key. Search is optional. After this, answers run on your account, not ours.",
    media: {
      kind: "image",
      testId: "guide-model",
      src: "/guide-model.png",
      alt: "Settings sheet with the Providers fields for base URL, model name, and API key.",
    },
  },
  {
    title: "Ask the real question",
    body:
      "Type what you're actually trying to understand. The answer arrives as a card you can keep and build on, instead of scrolling away in a chat log.",
    media: {
      kind: "video",
      testId: "guide-ask-video",
      src: "/guide-ask.webm",
      poster: "/guide-ask-poster.png",
      label: "Asking a question and watching the answer arrive as a card.",
    },
  },
  {
    title: "Branch when the thread splits",
    body:
      "Open a card's drawer to ask a follow-up, or pick a suggested chip. Drag cards by the header to make room; Fit brings the whole burrow back.",
    media: {
      kind: "video",
      testId: "guide-branch-video",
      src: "/guide-branch.webm",
      poster: "/guide-branch-poster.png",
      label: "Branching from a card, dragging it into place, and using a suggested follow-up.",
    },
  },
  {
    title: "Ask about one sentence",
    body:
      "Highlight a passage and ask about that exact text. The new card keeps the quote, so you don't have to re-explain the rest.",
    media: {
      kind: "video",
      testId: "guide-select-video",
      src: "/guide-select.webm",
      poster: "/guide-select-poster.png",
      label: "Selecting a passage and asking a question about it.",
    },
  },
  {
    title: "Find it again",
    body:
      "The sidebar holds every burrow. Hit ⌘K (Ctrl+K on Windows) and type a word—titles, questions, passages, and answers all match.",
    media: {
      kind: "video",
      testId: "guide-find-video",
      src: "/guide-find.webm",
      poster: "/guide-find-poster.png",
      label: "Opening the burrow sidebar and searching cards with a single word.",
    },
  },
  {
    title: "Optional: guess first",
    body:
      "Write down what you expect before you read the answer. BurrowAI compares the two and shows where you were off. Skip it when you're in a hurry.",
    media: {
      kind: "video",
      testId: "guide-predict-video",
      src: "/guide-predict.webm",
      poster: "/guide-predict-poster.png",
      label: "Writing a prediction and comparing it with the generated answer.",
    },
  },
  {
    title: "Catch up on the whole burrow",
    body:
      "Tap Catch up to turn every card into a short two-host podcast. A writer drafts it and a critic checks it against the burrow. If a run fails, the reason stays on the recap with a retry, so it never silently disappears.",
    media: {
      kind: "image",
      testId: "guide-recap",
      src: "/guide-recap.png",
      alt: "Recap sheet with the generated podcast player and its transcript.",
    },
  },
];

// The marquee is a highlight reel, not the feature contract; the tour explains
// how the pieces fit together.
const FEATURES = [
  "Canvas layout",
  "Ask follow-up questions",
  "Ask about a specific sentence",
  "Pretesting your intuition",
  "Turn canvas into podcasts",
  "Draw your questions",
  "Web search",
  "Export a web page",
  "BYOK",
  "Notify when answers land",
  "PWA",
];

function FeatureChip({ label }: { label: string }) {
  return (
    <span className="flex items-center gap-2 whitespace-nowrap rounded-full border border-border/70 bg-card px-3.5 py-1.5 text-xs font-medium text-foreground shadow-sm">
      <span className="size-1.5 rounded-full bg-emerald-500" aria-hidden />
      {label}
    </span>
  );
}

// One player for the frames and the lightbox; only the chrome differs.
function Player({
  video,
  testId,
  controls = false,
  className,
}: {
  video: Video;
  testId: string;
  controls?: boolean;
  className?: string;
}) {
  return (
    <video
      data-testid={testId}
      className={cn("block w-full bg-black", !video.portrait && "aspect-video", className)}
      style={video.portrait ? { aspectRatio: "390 / 844" } : undefined}
      controls={controls}
      autoPlay
      loop
      muted
      playsInline
      preload="metadata"
      poster={video.poster}
      aria-label={video.label}
    >
      <source src={video.src} type="video/webm" />
      {video.captions && (
        <track kind="captions" src={video.captions} srcLang="en" label="English" default />
      )}
    </video>
  );
}

function VideoSurface({
  video,
  testId,
  expandTestId,
  controls = false,
  chromeTop = 12,
  onOpen,
}: {
  video: Video;
  testId: string;
  expandTestId: string;
  controls?: boolean;
  chromeTop?: number;
  onOpen: (video: Video) => void;
}) {
  return (
    <div className="group relative">
      <Player video={video} testId={testId} controls={controls} />
      <button
        type="button"
        data-testid={expandTestId}
        onClick={() => onOpen(video)}
        aria-label={`Open ${video.label} wide`}
        className={cn(
          "absolute inset-x-0 top-0 cursor-zoom-in focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-emerald-500",
          controls ? "bottom-12" : "bottom-0",
        )}
      >
        <span
          className="absolute right-3 inline-flex items-center gap-1.5 rounded-md bg-black/70 px-2 py-1 text-[11px] font-medium text-white opacity-100 transition-opacity md:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100"
          style={{ top: chromeTop }}
        >
          <ExpandIcon className="size-3.5" />
          Expand
        </span>
      </button>
    </div>
  );
}

function BrowserFrame({ onOpen }: { onOpen: (video: Video) => void }) {
  return (
    <figure data-testid="walkthrough-desktop" className="min-w-0">
      <div className="overflow-hidden rounded-xl border bg-card shadow-lg">
        <div className="flex items-center gap-2 border-b bg-muted/60 px-3 py-2">
          <span className="flex gap-1.5" aria-hidden>
            <span className="size-2 rounded-full bg-muted-foreground/30" />
            <span className="size-2 rounded-full bg-muted-foreground/30" />
            <span className="size-2 rounded-full bg-muted-foreground/30" />
          </span>
          <span className="mx-auto rounded-md border bg-background px-3 py-0.5 text-[10px] text-muted-foreground">
            burrowai.dev
          </span>
          <span className="w-9" aria-hidden />
        </div>
        <VideoSurface
          video={WALKTHROUGH.desktop}
          testId="walkthrough-desktop-video"
          expandTestId="walkthrough-desktop-expand"
          controls
          onOpen={onOpen}
        />
      </div>
      <figcaption className="mt-2 text-center text-xs text-muted-foreground">Desktop</figcaption>
    </figure>
  );
}

function PhoneStatusIcons() {
  return (
    <span className="flex items-center gap-[3px]">
      <svg viewBox="0 0 18 12" className="h-3 w-[18px] fill-current" aria-hidden>
        <rect x="0" y="7" width="3" height="5" rx="0.8" />
        <rect x="5" y="5" width="3" height="7" rx="0.8" />
        <rect x="10" y="3" width="3" height="9" rx="0.8" />
        <rect x="15" y="1" width="3" height="11" rx="0.8" />
      </svg>
      <svg viewBox="0 0 16 12" className="h-3 w-4 fill-current" aria-hidden>
        <path d="M8 9.5a1.4 1.4 0 1 0 0 2.8 1.4 1.4 0 0 0 0-2.8Zm0-3.2a4.6 4.6 0 0 1 3.3 1.4l-1.1 1.1a3 3 0 0 0-4.4 0L4.7 7.7A4.6 4.6 0 0 1 8 6.3Zm0-3.2a7.8 7.8 0 0 1 5.6 2.3l-1.1 1.1a6.2 6.2 0 0 0-9 0L2.4 5.4A7.8 7.8 0 0 1 8 3.1Z" />
      </svg>
      <span className="flex h-3 w-6 items-center rounded-[3px] border border-current p-[1px]">
        <span className="h-full w-4 rounded-[1.5px] bg-current" />
      </span>
    </span>
  );
}

function PhoneFrame({ onOpen }: { onOpen: (video: Video) => void }) {
  return (
    <figure
      data-testid="walkthrough-mobile"
      className="mx-auto w-full max-w-[280px] md:mx-0 md:justify-self-end"
    >
      <div className="relative rounded-[2.75rem] bg-zinc-950 p-[3px] shadow-2xl ring-1 ring-black/10">
        <div className="relative overflow-hidden rounded-[2.6rem] bg-black">
          <VideoSurface
            video={WALKTHROUGH.mobile}
            testId="walkthrough-mobile-video"
            expandTestId="walkthrough-mobile-expand"
            controls
            // Clears the 32px status bar and the Dynamic Island.
            chromeTop={42}
            onOpen={onOpen}
          />
          <div
            className="pointer-events-none absolute inset-0 text-black/90"
            data-testid="walkthrough-mobile-chrome"
            aria-hidden
          >
            <div
              data-testid="walkthrough-mobile-status"
              className="absolute inset-x-0 top-0 flex h-8 items-center justify-between px-5 pt-1 text-[10px] font-semibold tracking-tight"
            >
              <span>9:41</span>
              <PhoneStatusIcons />
            </div>
            <span
              data-testid="walkthrough-mobile-island"
              className="absolute left-1/2 top-[9px] h-[26px] w-[90px] -translate-x-1/2 rounded-full bg-zinc-950"
            />
            <span
              data-testid="walkthrough-mobile-home"
              className="absolute bottom-[7px] left-1/2 h-[5px] w-[96px] -translate-x-1/2 rounded-full bg-black/80"
            />
          </div>
        </div>
      </div>
      <figcaption className="mt-2 text-center text-xs text-muted-foreground">Mobile</figcaption>
    </figure>
  );
}

function Svg({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden
    >
      {children}
    </svg>
  );
}

function ShareIcon({ className }: { className?: string }) {
  return (
    <Svg className={className}>
      <path d="M12 3v12" />
      <path d="m8 7 4-4 4 4" />
      <path d="M6 11H5a1 1 0 0 0-1 1v8a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-8a1 1 0 0 0-1-1h-1" />
    </Svg>
  );
}

function ChevronIcon({
  direction,
  className,
}: {
  direction: "left" | "right";
  className?: string;
}) {
  return (
    <Svg className={className}>
      <path d={direction === "left" ? "m15 5-7 7 7 7" : "m9 5 7 7-7 7"} />
    </Svg>
  );
}

function BookIcon({ className }: { className?: string }) {
  return (
    <Svg className={className}>
      <path d="M4 5a2 2 0 0 1 2-2h12v18H6a2 2 0 0 1-2-2Z" />
      <path d="M4 19a2 2 0 0 1 2-2h12" />
    </Svg>
  );
}

function TabsIcon({ className }: { className?: string }) {
  return (
    <Svg className={className}>
      <rect x="4" y="8" width="12" height="12" rx="2" />
      <path d="M8 8V6a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-2" />
    </Svg>
  );
}

function LockIcon({ className }: { className?: string }) {
  return (
    <Svg className={className}>
      <rect x="5" y="11" width="14" height="9" rx="2" />
      <path d="M8 11V8a4 4 0 0 1 8 0v3" />
    </Svg>
  );
}

function MenuIcon({ className }: { className?: string }) {
  return (
    <Svg className={className}>
      <path d="M12 5h.01M12 12h.01M12 19h.01" strokeWidth="3" />
    </Svg>
  );
}

function ExpandIcon({ className }: { className?: string }) {
  return (
    <Svg className={className}>
      <path d="M8 3H5a2 2 0 0 0-2 2v3" />
      <path d="M16 3h3a2 2 0 0 1 2 2v3" />
      <path d="M8 21H5a2 2 0 0 1-2-2v-3" />
      <path d="M16 21h3a2 2 0 0 0 2-2v-3" />
    </Svg>
  );
}

function CloseIcon({ className }: { className?: string }) {
  return (
    <Svg className={className}>
      <path d="m6 6 12 12M18 6 6 18" />
    </Svg>
  );
}

function Callout({
  children,
  align = "center",
}: {
  children: ReactNode;
  align?: "center" | "right";
}) {
  return (
    <span
      className={cn(
        "absolute -top-9 z-10 whitespace-nowrap rounded-md bg-emerald-600 px-2 py-1 text-[10px] font-semibold text-white shadow-sm",
        align === "center" ? "left-1/2 -translate-x-1/2" : "right-0",
      )}
    >
      {children}
      <span
        className={cn(
          "absolute top-full size-2 -translate-y-1/2 rotate-45 bg-emerald-600",
          align === "center" ? "left-1/2 -translate-x-1/2" : "right-3",
        )}
        aria-hidden
      />
    </span>
  );
}

function SafariToolbar() {
  return (
    <div
      role="img"
      aria-label="Safari toolbar with the Share button highlighted"
      className="mt-3 rounded-xl border bg-muted/30 px-4 pb-3 pt-12"
    >
      <div className="flex items-center justify-between text-muted-foreground">
        <span className="flex size-8 items-center justify-center">
          <ChevronIcon direction="left" className="size-4" />
        </span>
        <span className="flex size-8 items-center justify-center">
          <ChevronIcon direction="right" className="size-4" />
        </span>
        <span className="relative flex size-8 items-center justify-center">
          <Callout>Tap Share</Callout>
          <span className="flex size-8 items-center justify-center rounded-full bg-emerald-600 text-white shadow-sm ring-4 ring-emerald-500/20">
            <ShareIcon className="size-4" />
          </span>
        </span>
        <span className="flex size-8 items-center justify-center">
          <BookIcon className="size-4" />
        </span>
        <span className="flex size-8 items-center justify-center">
          <TabsIcon className="size-4" />
        </span>
      </div>
    </div>
  );
}

function ChromeToolbar() {
  return (
    <div
      role="img"
      aria-label="Chrome address bar with the menu button highlighted"
      className="mt-3 rounded-xl border bg-muted/30 px-3 pb-3 pt-12"
    >
      <div className="flex items-center gap-2">
        <div className="flex h-8 min-w-0 flex-1 items-center gap-1.5 rounded-full border bg-background px-3 text-[11px] text-muted-foreground">
          <LockIcon className="size-3 shrink-0" />
          <span className="truncate">burrowai.dev</span>
        </div>
        <span className="relative flex size-8 shrink-0 items-center justify-center">
          <Callout align="right">Tap menu</Callout>
          <span className="flex size-8 items-center justify-center rounded-full bg-emerald-600 text-white shadow-sm ring-4 ring-emerald-500/20">
            <MenuIcon className="size-4" />
          </span>
        </span>
      </div>
    </div>
  );
}

function GuideStepMedia({
  media,
  onOpen,
}: {
  media: GuideMedia;
  onOpen: (video: Video) => void;
}) {
  if (media.kind === "image") {
    return (
      <div className="mx-auto w-full max-w-[300px]">
        <div className="overflow-hidden rounded-[2rem] border-4 border-zinc-950 bg-zinc-950 shadow-2xl">
          <img
            data-testid={media.testId}
            src={media.src}
            alt={media.alt}
            loading="lazy"
            decoding="async"
            className="block w-full rounded-[1.7rem]"
          />
        </div>
      </div>
    );
  }

  return (
    <div className="overflow-hidden rounded-xl border bg-card shadow-lg">
      <VideoSurface
        video={media}
        testId={media.testId}
        expandTestId={`${media.testId}-expand`}
        onOpen={onOpen}
      />
    </div>
  );
}

function GuideStep({
  step,
  index,
  onOpen,
}: {
  step: GuideStep;
  index: number;
  onOpen: (video: Video) => void;
}) {
  const flip = index % 2 === 1;
  return (
    <li
      data-testid={`guide-step-${index + 1}`}
      className={cn(
        "grid items-center gap-5 rounded-2xl border border-border/60 px-4 py-8 shadow-sm md:grid-cols-2 md:gap-8 md:px-8 md:py-10",
        index % 2 === 0 ? "bg-muted/40" : "bg-card",
      )}
    >
      <div className={cn("min-w-0", flip && "md:order-2")}>
        <span className="text-xs font-medium text-muted-foreground">
          {String(index + 1).padStart(2, "0")}
        </span>
        <h3 className="mt-1 text-lg font-semibold tracking-tight">{step.title}</h3>
        <p className="mt-2 text-sm leading-6 text-muted-foreground">{step.body}</p>
      </div>
      <div className={cn("min-w-0", flip && "md:order-1")}>
        <GuideStepMedia media={step.media} onOpen={onOpen} />
      </div>
    </li>
  );
}

export function Landing({ signedIn }: { signedIn: boolean }) {
  const [preview, setPreview] = useState<Video | null>(null);
  return (
    <div data-testid="landing" className="db-page-safe min-h-dvh bg-background">
      <header className="mx-auto flex w-full max-w-5xl items-center justify-between gap-4 px-4 py-5">
        <a href="/" className="flex items-center gap-2.5">
          <img
            src="/burrowai_logo.png"
            alt=""
            className="size-9 rounded-lg object-contain"
            width={36}
            height={36}
          />
          <span className="text-sm font-semibold tracking-tight">BurrowAI</span>
        </a>
        <nav className="flex items-center gap-3 text-sm">
          {signedIn ? (
            <a href="/app" data-testid="open-workspace" className={secondary}>
              Open workspace
            </a>
          ) : (
            <a
              href="/sign-in"
              data-testid="landing-signin"
              className="font-medium underline-offset-4 hover:underline"
            >
              Sign in
            </a>
          )}
        </nav>
      </header>

      <main className="mx-auto w-full max-w-5xl px-4 pb-16">
        <section className="mx-auto max-w-2xl pt-10 text-center md:pt-16">
          <Badge variant="secondary" className="mb-4">
            Cloud-synced · BYOK · PWA
          </Badge>
          <h1 className="text-balance text-3xl font-semibold tracking-tight md:text-5xl">
            Deep research with AI the{" "}
            <span className="text-emerald-600 dark:text-emerald-400">smarter</span> way. Chat
            bubbles don&apos;t cut it.
          </h1>
          <p className="mx-auto mt-4 max-w-xl text-pretty text-sm text-muted-foreground md:text-base">
            BurrowAI gives you a canvas and every rabbithole becomes a branch you can grow. BYOK, Search compatible, PWA.
          </p>
          <div className="mt-6 flex flex-wrap items-center justify-center gap-2">
            {signedIn ? (
              <a href="/app" data-testid="landing-open" className={primary}>
                Continue to workspace
              </a>
            ) : (
              <a href="/sign-in" data-testid="landing-signup" className={primary}>
                Start a burrow
              </a>
            )}
          </div>
        </section>

        <section aria-label="Feature highlights" className="mt-10 md:mt-12">
          <Marquee
            data-testid="feature-marquee"
            pauseOnHover
            className="[--duration:60s] [mask-image:linear-gradient(to_right,transparent,black_8%,black_92%,transparent)]"
          >
            {FEATURES.map((feature) => (
              <FeatureChip key={feature} label={feature} />
            ))}
          </Marquee>
        </section>

        <section aria-labelledby="walkthrough-title" className="mt-12 md:mt-16">
          <h2 id="walkthrough-title" className="text-lg font-semibold tracking-tight">
            Walkthrough
          </h2>
          <div className="mt-4 grid gap-6 md:grid-cols-[minmax(0,1fr)_280px] md:items-start md:gap-5">
            <BrowserFrame onOpen={setPreview} />
            <PhoneFrame onOpen={setPreview} />
          </div>
        </section>

        <section aria-labelledby="guide-title" className="mt-12 md:mt-16">
          <h2 id="guide-title" className="text-lg font-semibold tracking-tight">
            The tour
          </h2>
          <p className="mt-1 max-w-2xl text-sm text-muted-foreground">
            Seven things, in the order you'll use them.
          </p>
          <ol data-testid="guide" className="mt-6 space-y-3">
            {GUIDE_STEPS.map((step, index) => (
              <GuideStep key={step.title} step={step} index={index} onOpen={setPreview} />
            ))}
          </ol>
        </section>

        <section aria-labelledby="install-title" className="mt-12">
          <h2 id="install-title" className="text-lg font-semibold tracking-tight">
            Install on your phone
          </h2>
          <p className="mt-1 text-sm text-muted-foreground">
            BurrowAI runs in the browser; add it to your home screen for a full-screen window.
          </p>
          <div className="mt-4 grid gap-3 md:grid-cols-2">
            <Card data-testid="install-ios" className="shadow-md">
              <CardContent className="py-4">
                <h3 className="text-sm font-semibold">iOS and iPadOS</h3>
                <SafariToolbar />
                <InstallSteps steps={INSTALL_STEPS.ios} />
              </CardContent>
            </Card>
            <Card data-testid="install-android" className="shadow-md">
              <CardContent className="py-4">
                <h3 className="text-sm font-semibold">Android</h3>
                <ChromeToolbar />
                <InstallSteps steps={INSTALL_STEPS.android} />
                <p className="mt-2 text-xs text-muted-foreground">
                  Menus can vary by browser.
                </p>
              </CardContent>
            </Card>
          </div>
        </section>
      </main>

      <Dialog open={preview !== null} onOpenChange={(open) => !open && setPreview(null)}>
        <DialogContent className="top-[6vh] w-fit max-w-[calc(100vw-24px)] border-0 bg-black p-0">
          <DialogTitle className="sr-only">{preview?.label ?? "Video"}</DialogTitle>
          {preview && (
            <div className="relative">
              <Player
                video={preview}
                testId="video-lightbox"
                controls
                className="mx-auto max-h-[82vh] w-auto max-w-full"
              />
              <button
                type="button"
                data-testid="video-lightbox-close"
                onClick={() => setPreview(null)}
                aria-label="Close video"
                className="absolute right-2 top-2 z-10 rounded-full bg-black/70 p-2 text-white transition-colors hover:bg-black/90 focus-visible:ring-2 focus-visible:ring-emerald-400"
              >
                <CloseIcon className="size-4" />
              </button>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
