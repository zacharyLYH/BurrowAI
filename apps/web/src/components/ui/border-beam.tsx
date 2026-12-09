import type { CSSProperties } from "react";
import { cn } from "@/lib/utils";

type BorderBeamProps = {
  size?: number;
  duration?: number;
  delay?: number;
  colorFrom?: string;
  colorTo?: string;
  className?: string;
  style?: CSSProperties;
  reverse?: boolean;
  initialOffset?: number;
  borderWidth?: number;
};

// Magic UI border beam, CSS-only: one bright arc travels the border of its
// relative parent. CSS (not JS) keeps screenshots and reduced-motion users
// deterministic while the layer stays out of the click path.
export function BorderBeam({
  className,
  size = 50,
  delay = 0,
  duration = 6,
  colorFrom = "#ffaa40",
  colorTo = "#9c40ff",
  style,
  reverse = false,
  initialOffset = 0,
  borderWidth = 1,
}: BorderBeamProps) {
  const maskImage = "linear-gradient(transparent, transparent), linear-gradient(#000, #000)";
  return (
    <div
      className={cn("pointer-events-none absolute inset-0 rounded-[inherit]", className)}
      style={
        {
          borderWidth,
          borderStyle: "solid",
          borderColor: "transparent",
          maskImage,
          WebkitMaskImage: maskImage,
          maskClip: "padding-box, border-box",
          WebkitMaskClip: "padding-box, border-box",
          maskComposite: "intersect",
          WebkitMaskComposite: "source-in",
        } as CSSProperties
      }
      aria-hidden
    >
      <div
        className="db-border-beam-runner absolute aspect-square"
        style={
          {
            width: size,
            offsetPath: `rect(0 auto auto 0 round ${size}px)`,
            backgroundImage: `linear-gradient(to left, ${colorFrom}, ${colorTo}, transparent)`,
            "--db-beam-start": `${reverse ? 100 - initialOffset : initialOffset}%`,
            "--db-beam-end": `${reverse ? -initialOffset : 100 + initialOffset}%`,
            "--db-beam-duration": `${duration}s`,
            "--db-beam-delay": `${-delay}s`,
            ...style,
          } as CSSProperties
        }
      />
    </div>
  );
}
