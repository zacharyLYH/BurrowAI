import { useState, type SubmitEvent } from "react";
import { TITLE_MAX, type Burrow } from "@burrowai/types";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { NewPageIcon } from "@/components/new-page-icon";
import {
  Sidebar,
  SidebarContent,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuAction,
  SidebarMenuButton,
  SidebarMenuItem,
  useSidebar,
} from "@/components/ui/sidebar";
import { toast } from "@/components/ui/sonner";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

type RenameBurrowHandler = (id: string, title: string) => Promise<string | null>;

function CollapseIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      className="size-4"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <path d="M4 5v14" />
      <path d="m15 6-6 6 6 6" />
    </svg>
  );
}

type BurrowSidebarProps = {
  burrows: Burrow[];
  selectedBurrowId: string;
  selectedBurrowTitle: string;
  onSelectBurrow: (id: string) => void;
  onCreateBurrow: () => void;
  onRenameBurrow: RenameBurrowHandler;
  onDeleteBurrow: (id: string) => Promise<string | null>;
};

export function BurrowSidebar({
  burrows,
  selectedBurrowId,
  selectedBurrowTitle,
  onSelectBurrow,
  onCreateBurrow,
  onRenameBurrow,
  onDeleteBurrow,
}: BurrowSidebarProps) {
  const { isMobile, setOpenMobile, toggleSidebar } = useSidebar();
  const [renamingBurrowId, setRenamingBurrowId] = useState<string | null>(null);
  const [renameTitleDraft, setRenameTitleDraft] = useState("");
  const [pendingDeleteBurrow, setPendingDeleteBurrow] = useState<Burrow | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);

  const openBurrow = (burrowId: string) => {
    onSelectBurrow(burrowId);
    if (isMobile) setOpenMobile(false);
  };

  const submitRename = async (submitEvent: SubmitEvent<HTMLFormElement>) => {
    submitEvent.preventDefault();
    if (!renamingBurrowId) return;
    const renamedTitle = renameTitleDraft.trim();
    if (!renamedTitle) return;
    const renameError = await onRenameBurrow(renamingBurrowId, renamedTitle);
    if (renameError) toast.error(renameError);
    else setRenamingBurrowId(null);
  };

  const confirmDelete = async () => {
    if (!pendingDeleteBurrow) return;
    setIsDeleting(true);
    const deleteError = await onDeleteBurrow(pendingDeleteBurrow.id);
    setIsDeleting(false);
    if (deleteError) toast.error(deleteError);
    else setPendingDeleteBurrow(null);
  };

  return (
    <Sidebar testId="burrow-sidebar">
      <SidebarHeader>
        <div className="flex items-center gap-1.5 px-1">
          <a
            href="/"
            data-testid="open-home"
            aria-label="Back to BurrowAI home"
            title="Back to BurrowAI home"
            className="shrink-0 rounded-md outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
          >
            <img
              src="/burrowai_logo.png"
              alt=""
              width={24}
              height={24}
              className="size-6 rounded-md object-contain"
            />
          </a>
          <span data-testid="burrow-title" className="min-w-0 flex-1 truncate text-sm font-semibold"             title={selectedBurrowTitle}
          >
            {selectedBurrowTitle}
          </span>
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                data-testid="new-burrow"
                aria-label="New burrow"
                size="xs"
                variant="outline"
                className="size-7 shrink-0 p-0"
                onClick={() => {
                  onCreateBurrow();
                  if (isMobile) setOpenMobile(false);
                }}
              >
                <NewPageIcon />
              </Button>
            </TooltipTrigger>
            <TooltipContent>New burrow</TooltipContent>
          </Tooltip>
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                data-testid="sidebar-collapse"
                aria-label="Collapse sidebar"
                size="xs"
                variant="ghost"
                className="size-7 shrink-0 p-0"
                onClick={toggleSidebar}
              >
                <CollapseIcon />
              </Button>
            </TooltipTrigger>
            <TooltipContent>Collapse sidebar</TooltipContent>
          </Tooltip>
        </div>
      </SidebarHeader>

      <SidebarContent data-testid="burrow-list">
        <SidebarGroup>
          <SidebarGroupLabel>Burrows</SidebarGroupLabel>
          <SidebarGroupContent>
            <SidebarMenu>
              {burrows.map((burrow) =>
                renamingBurrowId === burrow.id ? (
                  <SidebarMenuItem key={burrow.id}>
                    <form data-testid="rename-burrow-form" onSubmit={submitRename} className="flex gap-1 p-1">
                      <Input
                        autoFocus
                        data-testid={`rename-burrow-${burrow.id}`}
                        aria-label="Burrow title"
                        value={renameTitleDraft}
                        maxLength={TITLE_MAX}
                        onChange={(changeEvent) =>
                          setRenameTitleDraft(changeEvent.target.value)
                        }
                        onKeyDown={(keyEvent) => {
                          if (keyEvent.key === "Escape") setRenamingBurrowId(null);
                        }}
                        className="h-7 text-xs"
                      />
                      <Button data-testid={`rename-burrow-submit-${burrow.id}`} type="submit" size="xs">
                        Save
                      </Button>
                    </form>
                  </SidebarMenuItem>
                ) : (
                  <SidebarMenuItem key={burrow.id}>
                    <SidebarMenuButton
                      data-testid={`burrow-row-${burrow.id}`}
                      isActive={burrow.id === selectedBurrowId}
                      aria-current={burrow.id === selectedBurrowId ? "page" : undefined}
                      aria-label={burrow.title}
                      tooltip={burrow.title}
                      onClick={() => openBurrow(burrow.id)}
                    >
                      <span>{burrow.title}</span>
                    </SidebarMenuButton>
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <SidebarMenuAction
                          data-testid={`burrow-menu-${burrow.id}`}
                          aria-label={`Actions for ${burrow.title}`}
                          showOnHover
                        >
                          ⋯
                        </SidebarMenuAction>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="start" side="right">
                        <DropdownMenuItem
                          data-testid={`burrow-rename-${burrow.id}`}
                          onSelect={() => {
                            setRenamingBurrowId(burrow.id);
                            setRenameTitleDraft(burrow.title);
                          }}
                        >
                          Rename
                        </DropdownMenuItem>
                        <DropdownMenuSeparator />
                        <DropdownMenuItem
                          data-testid={`burrow-delete-${burrow.id}`}
                          className="text-destructive"
                          onSelect={() => setPendingDeleteBurrow(burrow)}
                        >
                          Delete
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </SidebarMenuItem>
                ),
              )}
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>
      </SidebarContent>

      {/* A burrow delete takes every card with it, so it asks first. */}
      <Dialog
        open={Boolean(pendingDeleteBurrow)}
        onOpenChange={(nextOpen) => !nextOpen && setPendingDeleteBurrow(null)}
      >
        <DialogContent
          data-testid="delete-burrow-dialog"
          aria-describedby={undefined}
          className="top-1/2 w-[360px] -translate-y-1/2 p-4"
        >
          <DialogTitle className="text-sm font-semibold">
            Delete “{pendingDeleteBurrow?.title}”?
          </DialogTitle>
          <p className="mt-1 text-xs text-muted-foreground">
            Every card in this burrow goes with it. This cannot be undone.
          </p>
          <div className="mt-4 flex justify-end gap-2">
            <Button
              data-testid="delete-burrow-cancel"
              size="sm"
              variant="ghost"
              onClick={() => setPendingDeleteBurrow(null)}
            >
              Keep
            </Button>
            <Button
              data-testid="delete-burrow-confirm"
              size="sm"
              className="bg-destructive text-background hover:bg-destructive/90"
              disabled={isDeleting}
              onClick={() => void confirmDelete()}
            >
              Delete
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </Sidebar>
  );
}

