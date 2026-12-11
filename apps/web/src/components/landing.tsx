import { useRef, useState, type ReactNode } from "react";
import { INSTALL_STEPS, InstallSteps } from "@/components/install";
import {
  FEATURES,
  GUIDE_STEPS,
  WALKTHROUGH,
  type GuideMedia,
  type GuideStep,
  type Video,
} from "@/components/landing-content";
import {
  BookIcon,
  ChevronIcon,
  CloseIcon,
  ExpandIcon,
  LockIcon,
  MenuIcon,
  ShareIcon,
  TabsIcon,
} from "@/components/landing-icons";
import { AnimatedGradientText } from "@/components/ui/animated-gradient-text";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Iphone } from "@/components/ui/iphone";
import { Marquee } from "@/components/ui/marquee";
import { ProgressiveBlur } from "@/components/ui/progressive-blur";
import { Safari } from "@/components/ui/safari";
import { useNearViewport } from "@/lib/use-near-viewport";
import { cn } from "@/lib/utils";

const primary =
  "inline-flex h-10 items-center justify-center rounded-md bg-primary px-4 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90";
const secondary =
  "inline-flex h-10 items-center justify-center rounded-md border bg-background px-4 text-sm font-medium transition-colors hover:bg-accent";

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
  const videoHostRef = useRef<HTMLVideoElement>(null);
  const isNear = useNearViewport(videoHostRef);
  return (
    <video
      ref={videoHostRef}
      data-testid={testId}
      className={cn("block w-full bg-black", !video.portrait && "aspect-video", className)}
      style={video.portrait ? { aspectRatio: "390 / 844" } : undefined}
      controls={controls}
      autoPlay
      loop
      muted
      playsInline
      preload="metadata"
      poster={isNear ? video.poster : undefined}
      aria-label={video.label}
    >
      {isNear && <source src={video.src} type="video/webm" />}
      {isNear && video.captions && (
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

function ExpandBadge({ topClass = "top-3" }: { topClass?: string }) {
  return (
    <span
      className={cn(
        "absolute right-3 inline-flex items-center gap-1.5 rounded-md bg-black/70 px-2 py-1 text-[11px] font-medium text-white opacity-100 transition-opacity md:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100",
        topClass,
      )}
    >
      <ExpandIcon className="size-3.5" />
      Expand
    </span>
  );
}

function BrowserFrame({ onOpen }: { onOpen: (video: Video) => void }) {
  const video = WALKTHROUGH.desktop;
  return (
    <figure data-testid="walkthrough-desktop" className="min-w-0">
      <div className="group relative">
        <Safari
          url="burrowai.dev"
          videoSrc={video.src}
          videoTestId="walkthrough-desktop-video"
          videoLabel={video.label}
          videoPoster={video.poster}
          videoPosterSmall={video.posterSmall}
          videoControls
          captions={video.captions}
        />
        <button
          type="button"
          data-testid="walkthrough-desktop-expand"
          onClick={() => onOpen(video)}
          aria-label={`Open ${video.label} wide`}
          className="absolute inset-x-0 bottom-12 top-[7%] z-20 cursor-zoom-in focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-emerald-500"
        >
          <ExpandBadge />
        </button>
      </div>
      <figcaption className="mt-2 text-center text-xs text-muted-foreground">Desktop</figcaption>
    </figure>
  );
}

function PhoneFrame({ onOpen }: { onOpen: (video: Video) => void }) {
  const video = WALKTHROUGH.mobile;
  return (
    <figure
      data-testid="walkthrough-mobile"
      className="mx-auto w-full max-w-[280px] md:mx-0 md:justify-self-end"
    >
      <div className="group relative">
        <Iphone
          videoSrc={video.src}
          videoTestId="walkthrough-mobile-video"
          videoLabel={video.label}
          videoPoster={video.poster}
          videoControls
          captions={video.captions}
        />
        <button
          type="button"
          data-testid="walkthrough-mobile-expand"
          onClick={() => onOpen(video)}
          aria-label={`Open ${video.label} wide`}
          className="absolute bottom-14 left-[5%] right-[5%] top-[4%] z-20 cursor-zoom-in rounded-[2.4rem] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-emerald-500"
        >
          <ExpandBadge topClass="top-10" />
        </button>
      </div>
      <figcaption className="mt-2 text-center text-xs text-muted-foreground">Mobile</figcaption>
    </figure>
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

function LandingHeader({ signedIn }: { signedIn: boolean }) {
  return (
    <header className="sticky top-0 z-30 border-b border-border/40 bg-background/70 backdrop-blur-md">
      <div className="mx-auto flex w-full max-w-6xl items-center justify-between gap-4 px-4 py-4 md:py-5">
        <a href="/" className="flex items-center gap-2.5">
          <img
            src="/logo-96.png"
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
              Your burrows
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
      </div>
      <ProgressiveBlur position="bottom" height="56px" className="top-full bottom-auto" />
    </header>
  );
}

function HeroSection({ signedIn }: { signedIn: boolean }) {
  return (
    <section className="mx-auto max-w-2xl pt-10 text-center md:pt-16">
      <Badge variant="secondary" className="mb-4">
        Cloud-synced · Your keys · Installable
      </Badge>
      <h1 className="text-balance text-3xl font-semibold tracking-tight md:text-5xl">
        Deep research with AI the{" "}
        <span className="text-emerald-600 dark:text-emerald-400">smarter</span> way. Chat
        bubbles don&apos;t cut it.
      </h1>
      <p className="mx-auto mt-4 max-w-xl text-pretty text-sm text-muted-foreground md:text-base">
        A canvas for deep research: every rabbithole becomes a branch you can grow. Bring
        your own model and search keys; install it like an app.
      </p>
      <div className="mt-6 flex flex-wrap items-center justify-center gap-2">
        {signedIn ? (
          <a href="/app" data-testid="landing-open" className={primary}>
            <AnimatedGradientText>Go to your burrows</AnimatedGradientText>
          </a>
        ) : (
          <a href="/sign-in" data-testid="landing-signup" className={primary}>
            <AnimatedGradientText>Start a burrow</AnimatedGradientText>
          </a>
        )}
      </div>
    </section>
  );
}

function FeatureMarquee() {
  return (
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
  );
}

function WalkthroughSection({ onOpen }: { onOpen: (video: Video) => void }) {
  return (
    <section aria-labelledby="walkthrough-title" className="mt-12 md:mt-16">
      <h2 id="walkthrough-title" className="text-lg font-semibold tracking-tight">
        Walkthrough
      </h2>
      <div className="mt-4 grid gap-6 md:grid-cols-[minmax(0,1fr)_280px] md:items-start md:gap-5">
        <BrowserFrame onOpen={onOpen} />
        <PhoneFrame onOpen={onOpen} />
      </div>
    </section>
  );
}

function TourSection({ onOpen }: { onOpen: (video: Video) => void }) {
  return (
    <section aria-labelledby="guide-title" className="mt-12 md:mt-16">
      <h2 id="guide-title" className="text-lg font-semibold tracking-tight">
        The tour
      </h2>
      <p className="mt-1 max-w-2xl text-sm text-muted-foreground">
        Seven things, in the order you'll use them.
      </p>
      <ol data-testid="guide" className="mt-6 space-y-3">
        {GUIDE_STEPS.map((step, index) => (
          <GuideStep key={step.title} step={step} index={index} onOpen={onOpen} />
        ))}
      </ol>
    </section>
  );
}

function InstallSection() {
  return (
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
            <p className="mt-2 text-xs text-muted-foreground">Menus can vary by browser.</p>
          </CardContent>
        </Card>
      </div>
    </section>
  );
}

function VideoLightbox({ preview, onClose }: { preview: Video | null; onClose: () => void }) {
  return (
    <Dialog open={preview !== null} onOpenChange={(open) => !open && onClose()}>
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
              onClick={onClose}
              aria-label="Close video"
              className="absolute right-2 top-2 z-10 rounded-full bg-black/70 p-2 text-white transition-colors hover:bg-black/90 focus-visible:ring-2 focus-visible:ring-emerald-400"
            >
              <CloseIcon className="size-4" />
            </button>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

export function Landing({ signedIn }: { signedIn: boolean }) {
  const [preview, setPreview] = useState<Video | null>(null);
  return (
    <div data-testid="landing" className="db-page-safe min-h-dvh bg-background">
      <LandingHeader signedIn={signedIn} />
      <main className="mx-auto w-full max-w-6xl px-4 pb-16">
        <HeroSection signedIn={signedIn} />
        <FeatureMarquee />
        <WalkthroughSection onOpen={setPreview} />
        <TourSection onOpen={setPreview} />
        <InstallSection />
      </main>
      <VideoLightbox preview={preview} onClose={() => setPreview(null)} />
    </div>
  );
}
