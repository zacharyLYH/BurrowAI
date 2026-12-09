import { useCallback, useEffect, useState } from "react";
import type { Recap, RecapJob } from "@burrowai/types";
import { apiFetch, apiJson } from "./api";

// The job lives in the API process; polling its list is the progress channel.
const POLL_MS = 1500;

export function useRecaps(burrowId: string) {
  const [recaps, setRecaps] = useState<Recap[]>([]);
  const [job, setJob] = useState<RecapJob | null>(null);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    const listed = await apiFetch(`/api/burrows/${burrowId}/recaps`);
    if (!listed.ok) return;
    const payload = (await listed.json()) as { recaps: Recap[]; job: RecapJob | null };
    setError("");
    setRecaps(payload.recaps);
    setJob(payload.job);
  }, [burrowId]);

  const create = useCallback(async () => {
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
    setError("");
    if (payload.job) setJob(payload.job);
    void load();
  }, [burrowId, load]);

  const remove = useCallback(
    async (recapId: string) => {
      const removed = await apiJson(`/burrows/${burrowId}/recaps/${recapId}`, "DELETE");
      if (!removed.ok) {
        setError("Could not delete the recap.");
        return;
      }
      void load();
    },
    [burrowId, load],
  );

  // Mounted only while the sheet is open, so polling always reflects a live UI.
  useEffect(() => {
    void load();
    const poll = window.setInterval(() => void load(), POLL_MS);
    return () => window.clearInterval(poll);
  }, [load]);

  return { recaps, job, error, create, remove };
}
