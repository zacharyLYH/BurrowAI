import { useCallback, useEffect, useState } from "react";
import type { Recap, RecapJob } from "@burrowai/types";
import { apiFetch, apiJson, serverErrorMessage } from "./api";

// The job lives in the API process; polling its list is the progress channel.
const POLL_MS = 1500;

export function useRecaps(burrowId: string) {
  const [recaps, setRecaps] = useState<Recap[]>([]);
  const [job, setJob] = useState<RecapJob | null>(null);
  const [error, setError] = useState("");
  const [loadError, setLoadError] = useState("");

  const load = useCallback(async () => {
    try {
      const listed = await apiFetch(`/api/burrows/${burrowId}/recaps`);
      if (!listed.ok) {
        setLoadError(await serverErrorMessage(listed));
        return;
      }
      const payload = (await listed.json()) as { recaps: Recap[]; job: RecapJob | null };
      setLoadError("");
      setRecaps(payload.recaps);
      setJob(payload.job);
    } catch {
      setLoadError("Could not reach the server.");
    }
  }, [burrowId]);

  const create = useCallback(async () => {
    setError("");
    try {
      const created = await apiJson(`/burrows/${burrowId}/recaps`, "POST");
      // Another tab or a double effect already asked; the live job is the truth.
      if (created.status === 409) {
        void load();
        return;
      }
      const payload = (await created.json().catch(() => ({}))) as {
        job?: RecapJob;
        error?: string;
      };
      if (!created.ok) {
        setError(payload.error ?? "Could not start the recap.");
        return;
      }
      if (payload.job) setJob(payload.job);
      void load();
    } catch {
      setError("Could not reach the server.");
    }
  }, [burrowId, load]);

  const retry = useCallback(
    async (recapId: string) => {
      setError("");
      try {
        const retried = await apiJson(
          `/burrows/${burrowId}/recaps/${recapId}/retry`,
          "POST",
        );
        const payload = (await retried.json().catch(() => ({}))) as {
          job?: RecapJob;
          error?: string;
        };
        if (!retried.ok) {
          // A job already running for this row is the truth, not a failure.
          if (retried.status === 409 && payload.error === "A recap is already being made.") {
            void load();
            return;
          }
          setError(payload.error ?? "Could not retry the recap.");
          return;
        }
        if (payload.job) setJob(payload.job);
        void load();
      } catch {
        setError("Could not reach the server.");
      }
    },
    [burrowId, load],
  );

  const remove = useCallback(
    async (recapId: string) => {
      try {
        const removed = await apiJson(`/burrows/${burrowId}/recaps/${recapId}`, "DELETE");
        if (!removed.ok) {
          setError("Could not delete the recap.");
          return;
        }
        void load();
      } catch {
        setError("Could not reach the server.");
      }
    },
    [burrowId, load],
  );

  // Mounted only while the sheet is open, so polling always reflects a live UI.
  useEffect(() => {
    void load();
    const poll = window.setInterval(() => void load(), POLL_MS);
    return () => window.clearInterval(poll);
  }, [load]);

  return { recaps, job, error, loadError, create, retry, remove };
}
