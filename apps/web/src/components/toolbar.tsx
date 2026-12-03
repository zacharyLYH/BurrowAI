import type { ReactNode } from "react";
import { useReactFlow, useViewport } from "@xyflow/react";
import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import { SidebarTrigger } from "@/components/ui/sidebar";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { toggleTheme, useSettings } from "@/lib/settings";

function HomeIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="size-4"
      aria-hidden
    >
      <path d="m3 10 9-7 9 7v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z" />
      <path d="M9 21v-8h6v8" />
    </svg>
  );
}

function ThemeIcon({ dark }: { dark: boolean }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="size-4"
      aria-hidden
    >
      {dark ? (
        <path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z" />
      ) : (
        <>
          <circle cx="12" cy="12" r="4" />
          <path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" />
        </>
      )}
    </svg>
  );
}

type Props = {
  onFit: () => void;
  onSettings: () => void;
  onPalette: () => void;
  onShortcuts: () => void;
  onExport: () => void;
  canExport: boolean;
};

function Sep() {
  return <Separator orientation="vertical" className="mx-0.5 h-4" />;
}

// Every toolbar item carries a tooltip; aria-label stays for screen readers.
function Tip({ label, children }: { label: string; children: ReactNode }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>{children}</TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}

export function Toolbar({
  onFit,
  onSettings,
  onPalette,
  onShortcuts,
  onExport,
  canExport,
}: Props) {
  const { zoomIn, zoomOut, zoomTo } = useReactFlow();
  const { zoom } = useViewport();
  const settings = useSettings();

  return (
    <div data-testid="toolbar" className="db-toolbar">
      <div className="db-toolbar-group">
        <Tip label="Back to home">
          <a
            href="/"
            data-testid="open-home"
            aria-label="Back to BurrowAI home"
            className="inline-flex size-6 shrink-0 items-center justify-center rounded-md text-foreground outline-none transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50"
          >
            <HomeIcon />
          </a>
        </Tip>
        <Sep />
        <Tip label="Burrows">
          <SidebarTrigger />
        </Tip>
        <Sep />
        <Tip label="Zoom out">
          <Button aria-label="Zoom out" size="xs" variant="ghost" onClick={() => void zoomOut({ duration: 150 })}>
            −
          </Button>
        </Tip>
        <Sep />
        <Tip label="Reset zoom to 100%">
          <Button
            aria-label="Reset zoom"
            data-testid="zoom-percent"
            size="xs"
            variant="ghost"
            className="tabular-nums"
            onClick={() => void zoomTo(1, { duration: 200 })}
          >
            {Math.round(zoom * 100)}%
          </Button>
        </Tip>
        <Sep />
        <Tip label="Zoom in">
          <Button aria-label="Zoom in" size="xs" variant="ghost" onClick={() => void zoomIn({ duration: 150 })}>
            +
          </Button>
        </Tip>
        <Sep />
        <Tip label="Fit to screen">
          <Button aria-label="Fit" size="xs" variant="ghost" onClick={onFit}>
            Fit
          </Button>
        </Tip>
        <Sep />
        <Tip label="Download a standalone HTML document">
          <Button
            aria-label="Export as HTML"
            data-testid="export"
            size="xs"
            variant="ghost"
            disabled={!canExport}
            onClick={onExport}
          >
            Export
          </Button>
        </Tip>
        <Sep />
        <Tip label="Search and commands (⌘K)">
          <Button
            aria-label="Palette"
            data-testid="open-palette"
            size="xs"
            variant="ghost"
            onClick={onPalette}
          >
            ⌘K
          </Button>
        </Tip>
        <Sep />
        <Tip label={settings.theme === "dark" ? "Switch to light theme" : "Switch to dark theme"}>
          <Button
            aria-label="Toggle theme"
            data-testid="theme-toggle"
            data-theme-value={settings.theme}
            size="xs"
            variant="ghost"
            onClick={toggleTheme}
          >
            <ThemeIcon dark={settings.theme === "dark"} />
          </Button>
        </Tip>
        <Sep />
        <Tip label="Keyboard shortcuts (?)">
          <Button aria-label="Shortcuts" size="xs" variant="ghost" onClick={onShortcuts}>
            ?
          </Button>
        </Tip>
        <Sep />
        <Tip label="Settings">
          <Button
            aria-label="Settings"
            data-testid="open-settings"
            size="xs"
            variant="ghost"
            onClick={onSettings}
          >
            ⚙
          </Button>
        </Tip>
      </div>
    </div>
  );
}
