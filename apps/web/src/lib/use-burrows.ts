import { useCallback, useEffect, useState } from "react";
import type { Burrow } from "@burrowai/types";
import { apiFetch, apiJson, errorText, serverErrorMessage } from "./api";

type BurrowWriteOutcome = { burrow: Burrow } | { error: string };

const storageKey = (userId: string) => `burrowai:burrow:${userId}`;

export const recallBurrow = (userId: string) => localStorage.getItem(storageKey(userId));

export const rememberBurrow = (userId: string, id: string) =>
  localStorage.setItem(storageKey(userId), id);

const writeBurrow = async (
  path: string,
  method: "POST" | "PATCH",
  requestBody: unknown,
): Promise<BurrowWriteOutcome> => {
  try {
    const writeResponse = await apiJson(path, method, requestBody);
    return writeResponse.ok
      ? { burrow: ((await writeResponse.json()) as { burrow: Burrow }).burrow }
      : { error: await serverErrorMessage(writeResponse) };
  } catch {
    return { error: "Could not reach the server." };
  }
};

// The list is the source of truth for the sidebar; the selected burrow only
// names an id, so a rename never reloads its canvas.
export function useBurrows() {
  const [burrows, setBurrows] = useState<Burrow[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");

  const loadBurrows = useCallback(async () => {
    setLoading(true);
    setLoadError("");
    try {
      const listResponse = await apiFetch("/api/burrows");
      if (!listResponse.ok) throw new Error(await serverErrorMessage(listResponse));
      setBurrows(((await listResponse.json()) as { burrows: Burrow[] }).burrows);
    } catch (loadCause) {
      setLoadError(errorText(loadCause));
    } finally {
      setLoading(false);
    }
  }, []);

  const create = async (title: string): Promise<BurrowWriteOutcome> => {
    const createOutcome = await writeBurrow("/burrows", "POST", { title });
    if ("burrow" in createOutcome)
      setBurrows((previousBurrows) => [...previousBurrows, createOutcome.burrow]);
    return createOutcome;
  };

  // The server renamed the burrow after its root title streamed in.
  const retitle = (id: string, title: string) =>
    setBurrows((previousBurrows) =>
      previousBurrows.map((listedBurrow) =>
        listedBurrow.id === id ? { ...listedBurrow, title } : listedBurrow,
      ),
    );

  // A rejected rename keeps the stored title, so the sidebar never lies.
  const rename = async (id: string, title: string): Promise<string | null> => {
    const renameOutcome = await writeBurrow(`/burrows/${id}`, "PATCH", { title });
    if ("error" in renameOutcome) return renameOutcome.error;
    setBurrows((previousBurrows) =>
      previousBurrows.map((listedBurrow) =>
        listedBurrow.id === id ? renameOutcome.burrow : listedBurrow,
      ),
    );
    return null;
  };

  // Hard delete on the server; the cards go with the burrow.
  const remove = async (id: string): Promise<string | null> => {
    try {
      const deleteResponse = await apiFetch(`/api/burrows/${id}`, { method: "DELETE" });
      if (!deleteResponse.ok) return await serverErrorMessage(deleteResponse);
    } catch {
      return "Could not reach the server.";
    }
    setBurrows((previousBurrows) =>
      previousBurrows.filter((listedBurrow) => listedBurrow.id !== id),
    );
    return null;
  };

  useEffect(() => {
    void loadBurrows();
  }, [loadBurrows]);

  return { burrows, loading, loadError, reload: loadBurrows, create, rename, retitle, remove };
}
