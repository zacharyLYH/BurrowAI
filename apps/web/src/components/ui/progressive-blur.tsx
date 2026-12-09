import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

type ProgressiveBlurProps = {
  className?: string;
  height?: string;
  position?: "top" | "bottom" | "both";
  blurLevels?: number[];
  children?: ReactNode;
};

// Magic UI progressive blur: stacked backdrop filters with graduated masks, so
// content fades into the page edge instead of stopping at a hard line.
export function ProgressiveBlur({
  className,
  height = "30%",
  position = "bottom",
  blurLevels = [0.5, 1, 2, 4, 8, 16, 32, 64],
  children,
}: ProgressiveBlurProps) {
  const maskFor = (startPercent: number, midPercent: number, endPercent: number) => {
    const direction = position === "top" ? "to top" : "to bottom";
    if (position === "both") {
      return "linear-gradient(rgba(0,0,0,0) 0%, rgba(0,0,0,1) 5%, rgba(0,0,0,1) 95%, rgba(0,0,0,0) 100%)";
    }
    return `linear-gradient(${direction}, rgba(0,0,0,0) ${startPercent}%, rgba(0,0,0,1) ${midPercent}%, rgba(0,0,0,1) ${endPercent}%, rgba(0,0,0,0) ${endPercent + 12.5}%)`;
  };

  return (
    <div
      className={cn(
        "gradient-blur pointer-events-none absolute inset-x-0 z-10",
        position === "top" && "top-0",
        position === "bottom" && "bottom-0",
        position === "both" && "inset-y-0",
        className,
      )}
      style={{ height: position === "both" ? "100%" : height }}
      aria-hidden
    >
      <div
        className="absolute inset-0"
        style={{
          zIndex: 1,
          backdropFilter: `blur(${blurLevels[0]}px)`,
          WebkitBackdropFilter: `blur(${blurLevels[0]}px)`,
          maskImage: maskFor(0, 12.5, 25),
          WebkitMaskImage: maskFor(0, 12.5, 25),
        }}
      />
      {blurLevels.slice(1, -1).map((blurLevel, index) => {
        const blurIndex = index + 1;
        const startPercent = blurIndex * 12.5;
        const midPercent = (blurIndex + 1) * 12.5;
        const endPercent = (blurIndex + 2) * 12.5;
        const mask = maskFor(startPercent, midPercent, endPercent);
        return (
          <div
            key={`blur-${index}`}
            className="absolute inset-0"
            style={{
              zIndex: index + 2,
              backdropFilter: `blur(${blurLevel}px)`,
              WebkitBackdropFilter: `blur(${blurLevel}px)`,
              maskImage: mask,
              WebkitMaskImage: mask,
            }}
          />
        );
      })}
      <div
        className="absolute inset-0"
        style={{
          zIndex: blurLevels.length,
          backdropFilter: `blur(${blurLevels[blurLevels.length - 1]}px)`,
          WebkitBackdropFilter: `blur(${blurLevels[blurLevels.length - 1]}px)`,
          maskImage: maskFor(87.5, 100, 112.5),
          WebkitMaskImage: maskFor(87.5, 100, 112.5),
        }}
      />
      {children}
    </div>
  );
}
