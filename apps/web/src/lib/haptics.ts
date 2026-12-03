// Vibration is a mobile nicety. Desktop browsers and iOS Safari expose no
// vibrate(), so every call is a silent no-op there. Durations live here so the
// whole app shares one feel.
const vibrate = (pattern: number | number[]) => {
  if (typeof navigator === "undefined" || typeof navigator.vibrate !== "function") return;
  try {
    navigator.vibrate(pattern);
  } catch {
    // Some browsers expose vibrate() but reject it outside a user gesture.
  }
};

export const haptics = {
  tap: () => vibrate(10),
  success: () => vibrate([20, 30, 20]),
  soft: () => vibrate(8),
  dragStart: () => vibrate(15),
  dragEnd: () => vibrate(15),
};
