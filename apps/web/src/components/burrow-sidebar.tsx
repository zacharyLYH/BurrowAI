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

type Rename = (id: string, title: string) => Promise<string | null>;

type Props = {
  burrows: Burrow[];
  selectedId: string;
  selectedTitle: string;
  onSelect: (id: string) => void;
  onNew: () => void;
  onRename: Rename;
  onDelete: (id: string) => Promise<string | null>;
};

export function BurrowSidebar({
  burrows,
  selectedId,
  selectedTitle,
  onSelect,
  onNew,
  onRename,
  onDelete,
}: Props) {
  const { isMobile, setOpenMobile } = useSidebar();
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const [deleting, setDeleting] = useState<Burrow | null>(null);
  const [busy, setBusy] = useState(false);

  const choose = (id: string) => {
    onSelect(id);
    if (isMobile) setOpenMobile(false);
  };

  const submitRename = async (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!renamingId) return;
    const title = renameDraft.trim();
    if (!title) return;
    const error = await onRename(renamingId, title);
    if (error) toast.error(error);
    else setRenamingId(null);
  };

  const confirmDelete = async () => {
    if (!deleting) return;
    setBusy(true);
    const error = await onDelete(deleting.id);
    setBusy(false);
    if (error) toast.error(error);
    else setDeleting(null);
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
          <span data-testid="burrow-title" className="min-w-0 flex-1 truncate text-sm font-semibold" title={selectedTitle}>
            {selectedTitle}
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
                  onNew();
                  if (isMobile) setOpenMobile(false);
                }}
              >
                <NewPageIcon />
              </Button>
            </TooltipTrigger>
            <TooltipContent>New burrow</TooltipContent>
          </Tooltip>
        </div>
      </SidebarHeader>

      <SidebarContent data-testid="burrow-list">
        <SidebarGroup>
          <SidebarGroupLabel>Burrows</SidebarGroupLabel>
          <SidebarGroupContent>
            <SidebarMenu>
              {burrows.map((burrow) =>
                renamingId === burrow.id ? (
                  <SidebarMenuItem key={burrow.id}>
                    <form data-testid="rename-burrow-form" onSubmit={submitRename} className="flex gap-1 p-1">
                      <Input
                        autoFocus
                        data-testid={`rename-burrow-${burrow.id}`}
                        aria-label="Burrow title"
                        value={renameDraft}
                        maxLength={TITLE_MAX}
                        onChange={(event) => setRenameDraft(event.target.value)}
                        onKeyDown={(event) => {
                          if (event.key === "Escape") setRenamingId(null);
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
                      isActive={burrow.id === selectedId}
                      aria-current={burrow.id === selectedId ? "page" : undefined}
                      aria-label={burrow.title}
                      tooltip={burrow.title}
                      onClick={() => choose(burrow.id)}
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
                            setRenamingId(burrow.id);
                            setRenameDraft(burrow.title);
                          }}
                        >
                          Rename
                        </DropdownMenuItem>
                        <DropdownMenuSeparator />
                        <DropdownMenuItem
                          data-testid={`burrow-delete-${burrow.id}`}
                          className="text-destructive"
                          onSelect={() => setDeleting(burrow)}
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
      <Dialog open={Boolean(deleting)} onOpenChange={(next) => !next && setDeleting(null)}>
        <DialogContent
          data-testid="delete-burrow-dialog"
          aria-describedby={undefined}
          className="top-1/2 w-[360px] -translate-y-1/2 p-4"
        >
          <DialogTitle className="text-sm font-semibold">
            Delete “{deleting?.title}”?
          </DialogTitle>
          <p className="mt-1 text-xs text-muted-foreground">
            Every card in this burrow goes with it. This cannot be undone.
          </p>
          <div className="mt-4 flex justify-end gap-2">
            <Button
              data-testid="delete-burrow-cancel"
              size="sm"
              variant="ghost"
              onClick={() => setDeleting(null)}
            >
              Keep
            </Button>
            <Button
              data-testid="delete-burrow-confirm"
              size="sm"
              className="bg-destructive text-background hover:bg-destructive/90"
              disabled={busy}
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

