import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

// A phone owns the Return key (newline, never send), draws its own selection
// menu, and has no keyboard shortcuts. Touch is the coarse pointer.
export const isTouch = () => window.matchMedia("(pointer: coarse)").matches;
