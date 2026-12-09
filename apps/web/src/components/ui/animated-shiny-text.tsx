import type { ComponentPropsWithoutRef, CSSProperties } from "react";
import { cn } from "@/lib/utils";

type AnimatedShinyTextProps = ComponentPropsWithoutRef<"span"> & {
  shimmerWidth?: number;
  shimmerColor?: string;
};

// Magic UI shiny text, colour-safe: the base text is a soft tint of the shine
// colour and the moving band brightens it, so it reads on light and dark CTAs.
export function AnimatedShinyText({
  children,
  className,
  shimmerWidth = 100,
  shimmerColor = "var(--foreground)",
  style,
  ...props
}: AnimatedShinyTextProps) {
  return (
    <span
      style={
        {
          "--shiny-width": `${shimmerWidth}px`,
          backgroundImage: `linear-gradient(90deg, color-mix(in srgb, ${shimmerColor} 55%, transparent) 0%, ${shimmerColor} 50%, color-mix(in srgb, ${shimmerColor} 55%, transparent) 100%)`,
          ...style,
        } as CSSProperties
      }
      className={cn(
        "animate-shiny-text bg-[length:var(--shiny-width)_100%] bg-clip-text bg-no-repeat text-transparent",
        "motion-reduce:animate-none",
        className,
      )}
      {...props}
    >
      {children}
    </span>
  );
}
