import type { ReactNode } from "react";
import { useReactFlow, useViewport } from "@xyflow/react";
import { NewPageIcon } from "@/components/new-page-icon";
import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import { SidebarTrigger } from "@/components/ui/sidebar";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { toggleTheme, useSettings } from "@/lib/settings";

function ThemeIcon({ isDark }: { isDark: boolean }) {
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
      {isDark ? (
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

type ToolbarProps = {
  onFit: () => void;
  onNew: () => void;
  onSettings: () => void;
  onPalette: () => void;
  onShortcuts: () => void;
  onExport: () => void;
  canExport: boolean;
};

function ToolbarSeparator() {
  return <Separator orientation="vertical" className="mx-0.5 h-4" />;
}

// Every toolbar item carries a tooltip; aria-label stays for screen readers.
function ToolbarTip({ label, children }: { label: string; children: ReactNode }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>{children}</TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}

export function Toolbar({
  onFit,
  onNew,
  onSettings,
  onPalette,
  onShortcuts,
  onExport,
  canExport,
}: ToolbarProps) {
  const { zoomIn, zoomOut, zoomTo } = useReactFlow();
  const { zoom: viewportZoom } = useViewport();
  const settings = useSettings();

  return (
    <div data-testid="toolbar" className="db-toolbar">
      <div className="db-toolbar-group">
        <ToolbarTip label="New burrow">
          <Button
            aria-label="New burrow"
            data-testid="toolbar-new-burrow"
            size="xs"
            variant="ghost"
            onClick={onNew}
          >
            <NewPageIcon />
          </Button>
        </ToolbarTip>
        <ToolbarSeparator />
        <ToolbarTip label="Burrows">
          <SidebarTrigger />
        </ToolbarTip>
        <ToolbarSeparator />
        <ToolbarTip label="Zoom out">
          <Button aria-label="Zoom out" size="xs" variant="ghost" onClick={() => void zoomOut({ duration: 150 })}>
            −
          </Button>
        </ToolbarTip>
        <ToolbarSeparator />
        <ToolbarTip label="Reset zoom to 100%">
          <Button
            aria-label="Reset zoom"
            data-testid="zoom-percent"
            size="xs"
            variant="ghost"
            className="tabular-nums"
            onClick={() => void zoomTo(1, { duration: 200 })}
          >
            {Math.round(viewportZoom * 100)}%
          </Button>
        </ToolbarTip>
        <ToolbarSeparator />
        <ToolbarTip label="Zoom in">
          <Button aria-label="Zoom in" size="xs" variant="ghost" onClick={() => void zoomIn({ duration: 150 })}>
            +
          </Button>
        </ToolbarTip>
        <ToolbarSeparator />
        <ToolbarTip label="Fit to screen">
          <Button aria-label="Fit" size="xs" variant="ghost" onClick={onFit}>
            Fit
          </Button>
        </ToolbarTip>
        <ToolbarSeparator />
        <ToolbarTip label="Download a standalone HTML document">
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
        </ToolbarTip>
        <ToolbarSeparator />
        <ToolbarTip label="Search and commands (⌘K)">
          <Button
            aria-label="Palette"
            data-testid="open-palette"
            size="xs"
            variant="ghost"
            onClick={onPalette}
          >
            ⌘K
          </Button>
        </ToolbarTip>
        <ToolbarSeparator />
        <ToolbarTip
          label={settings.theme === "dark" ? "Switch to light theme" : "Switch to dark theme"}
        >
          <Button
            aria-label="Toggle theme"
            data-testid="theme-toggle"
            data-theme-value={settings.theme}
            size="xs"
            variant="ghost"
            onClick={toggleTheme}
          >
            <ThemeIcon isDark={settings.theme === "dark"} />
          </Button>
        </ToolbarTip>
        <ToolbarSeparator />
        <ToolbarTip label="Keyboard shortcuts (?)">
          <Button aria-label="Shortcuts" size="xs" variant="ghost" onClick={onShortcuts}>
            ?
          </Button>
        </ToolbarTip>
        <ToolbarSeparator />
        <ToolbarTip label="Settings">
          <Button
            aria-label="Settings"
            data-testid="open-settings"
            size="xs"
            variant="ghost"
            onClick={onSettings}
          >
            ⚙
          </Button>
        </ToolbarTip>
      </div>
    </div>
  );
}
