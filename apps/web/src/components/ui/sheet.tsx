import * as React from "react";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { motion, useDragControls } from "motion/react";
import { haptics } from "@/lib/haptics";
import { cn, isTouch } from "@/lib/utils";

const Sheet = DialogPrimitive.Root;
const SheetClose = DialogPrimitive.Close;
const SheetTitle = DialogPrimitive.Title;

function SheetContent({
  className,
  side = "right",
  onDismiss,
  children,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Content> & {
  side?: "left" | "right";
  onDismiss?: () => void;
}) {
  const dragControls = useDragControls();
  // A phone bottom sheet is dragged down to dismiss; desktop slides sideways.
  const draggable = Boolean(onDismiss) && isTouch();

  return (
    <DialogPrimitive.Portal>
      <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-black/25" />
      <DialogPrimitive.Content asChild {...props}>
        <motion.div
          className={cn("db-sheet outline-none", side === "left" && "db-sheet-left", className)}
          drag={draggable ? "y" : false}
          // Drag only from the grip, so the sheet body keeps scrolling.
          dragListener={false}
          dragControls={dragControls}
          dragConstraints={{ top: 0, bottom: 0 }}
          dragElastic={{ top: 0, bottom: 0.5 }}
          dragSnapToOrigin
          onDragEnd={(_event, info) => {
            if (info.offset.y > 96 || info.velocity.y > 480) {
              haptics.soft();
              onDismiss?.();
            }
          }}
        >
          {draggable && (
            <button
              type="button"
              aria-label="Drag to dismiss"
              className="db-sheet-grip"
              onPointerDown={(event) => dragControls.start(event)}
            >
              <span />
            </button>
          )}
          {children}
        </motion.div>
      </DialogPrimitive.Content>
    </DialogPrimitive.Portal>
  );
}

export { Sheet, SheetClose, SheetContent, SheetTitle };
