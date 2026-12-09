import type { ReactNode } from "react";
import { useReactFlow, useViewport } from "@xyflow/react";
import { NewPageIcon } from "@/components/new-page-icon";
import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import { SidebarTrigger } from "@/components/ui/sidebar";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

type ToolbarProps = {
  onFit: () => void;
  onNew: () => void;
  onSettings: () => void;
  onPalette: () => void;
  onCatchUp: () => void;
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

export function Toolbar({ onFit, onNew, onSettings, onPalette, onCatchUp }: ToolbarProps) {
  const { zoomIn, zoomOut, zoomTo } = useReactFlow();
  const { zoom: viewportZoom } = useViewport();

  return (
    <div data-testid="toolbar" className="db-toolbar">
      <div className="db-toolbar-group">
        <ToolbarTip label="Turn the whole burrow into a podcast">
          <Button data-testid="toolbar-catch-up" size="xs" onClick={onCatchUp}>
            ▶ Catch up
          </Button>
        </ToolbarTip>
        <ToolbarSeparator />
        <ToolbarTip label="Burrows">
          <SidebarTrigger />
        </ToolbarTip>
        <ToolbarSeparator />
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
        <div className="flex items-center">
          <ToolbarTip label="Zoom out">
            <Button aria-label="Zoom out" size="xs" variant="ghost" onClick={() => void zoomOut({ duration: 150 })}>
              −
            </Button>
          </ToolbarTip>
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
          <ToolbarTip label="Zoom in">
            <Button aria-label="Zoom in" size="xs" variant="ghost" onClick={() => void zoomIn({ duration: 150 })}>
              +
            </Button>
          </ToolbarTip>
        </div>
        <ToolbarSeparator />
        <ToolbarTip label="Fit to screen">
          <Button aria-label="Fit" size="xs" variant="ghost" onClick={onFit}>
            Fit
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
