import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";

export function Notice({ children }: { children: ReactNode }) {
  return (
    <div className="flex h-dvh items-center justify-center gap-2 p-6 text-center text-sm text-muted-foreground">
      {children}
    </div>
  );
}

export function LoadFailureNotice({
  failureMessage,
  onRetryLoad,
}: {
  failureMessage: string;
  onRetryLoad: () => void;
}) {
  return (
    <Notice>
      {failureMessage}
      <Button size="sm" variant="outline" onClick={onRetryLoad}>
        Retry
      </Button>
    </Notice>
  );
}
