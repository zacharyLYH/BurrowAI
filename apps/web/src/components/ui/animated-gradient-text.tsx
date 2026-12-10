import type { ComponentPropsWithoutRef, CSSProperties } from "react";
import { cn } from "@/lib/utils";

type AnimatedGradientTextProps = ComponentPropsWithoutRef<"span"> & {
  speed?: number;
  colorFrom?: string;
  colorTo?: string;
};

// Magic UI animated gradient text: one looping gradient clipped to the glyphs.
export function AnimatedGradientText({
  children,
  className,
  speed = 1,
  colorFrom = "#ffaa40",
  colorTo = "#9c40ff",
  style,
  ...props
}: AnimatedGradientTextProps) {
  return (
    <span
      style={
        {
          "--bg-size": `${speed * 300}%`,
          backgroundImage: `linear-gradient(90deg, ${colorFrom}, ${colorTo}, ${colorFrom})`,
          backgroundSize: "var(--bg-size) 100%",
          ...style,
        } as CSSProperties
      }
      className={cn(
        "animate-gradient inline bg-clip-text text-transparent motion-reduce:animate-none",
        className,
      )}
      {...props}
    >
      {children}
    </span>
  );
}
