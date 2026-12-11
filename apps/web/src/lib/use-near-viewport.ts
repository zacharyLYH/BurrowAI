import { useEffect, useState, type RefObject } from "react";

// Media below the fold should not download until the reader is close to it.
// One observer per host, disconnected after the first hit.
export function useNearViewport<T extends Element>(
  hostRef: RefObject<T | null>,
  rootMargin = "300px 0px",
) {
  const [isNear, setIsNear] = useState(false);
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return;
        setIsNear(true);
        observer.disconnect();
      },
      { rootMargin },
    );
    observer.observe(host);
    return () => observer.disconnect();
  }, [hostRef, rootMargin]);
  return isNear;
}
