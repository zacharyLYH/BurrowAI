import type { ComponentProps } from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@/lib/utils";

const bubbleVariants = cva("flex w-fit max-w-[85%] min-w-0 flex-col gap-1", {
  variants: {
    variant: {
      default:
        "*:data-[slot=bubble-content]:bg-primary *:data-[slot=bubble-content]:text-primary-foreground",
      secondary:
        "*:data-[slot=bubble-content]:bg-secondary *:data-[slot=bubble-content]:text-secondary-foreground",
      muted: "*:data-[slot=bubble-content]:bg-muted",
      outline:
        "*:data-[slot=bubble-content]:border-border *:data-[slot=bubble-content]:bg-background",
    },
  },
  defaultVariants: { variant: "default" },
});

function BubbleGroup({ className, ...props }: ComponentProps<"div">) {
  return (
    <div data-slot="bubble-group" className={cn("flex min-w-0 flex-col gap-2", className)} {...props} />
  );
}

function Bubble({
  variant = "default",
  align = "start",
  className,
  ...props
}: ComponentProps<"div"> &
  VariantProps<typeof bubbleVariants> & { align?: "start" | "end" }) {
  return (
    <div
      data-slot="bubble"
      data-align={align}
      className={cn(bubbleVariants({ variant }), align === "end" && "self-end", className)}
      {...props}
    />
  );
}

function BubbleContent({ className, ...props }: ComponentProps<"div">) {
  return (
    <div
      data-slot="bubble-content"
      className={cn(
        "w-fit max-w-full min-w-0 overflow-hidden rounded-xl border border-transparent px-3 py-2 text-sm leading-relaxed break-words",
        className,
      )}
      {...props}
    />
  );
}

export { BubbleGroup, Bubble, BubbleContent };
