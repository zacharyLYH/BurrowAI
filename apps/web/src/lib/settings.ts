import {
  READING_MAX as MAX_READING,
  READING_MIN as MIN_READING,
  type Preset,
  type UserSettings,
} from "@burrowai/types";
import { toast } from "@/components/ui/sonner";
import { apiFetch, apiJson } from "./api";
import { createStore, useStore } from "./store";

export type PresetSurface = "selection" | "followUp";
type PresetSets = { selection: Preset[]; followUp: Preset[]; link: boolean };

export type Settings = Omit<UserSettings, "presets"> & { presets: PresetSets };

export const DEFAULT_PRESETS: PresetSets = {
  selection: [
    { label: "Explain", instruction: "Explain this clearly for someone who knows the basics." },
    { label: "ELI5", instruction: "Explain like I'm five. Concrete, simple, no jargon." },
    { label: "Go deeper", instruction: "Go deeper: mechanisms, tradeoffs, edge cases." },
  ],
  followUp: [
    { label: "Go deeper", instruction: "Go deeper: mechanisms, tradeoffs, edge cases." },
    { label: "Example", instruction: "Give one concrete worked example." },
    { label: "Critique", instruction: "What is weakest here? Steelman the counter-case." },
  ],
  link: false,
};

export { MAX_READING, MIN_READING };

const DEFAULT_SETTINGS: Settings = {
  theme: "light",
  readingSize: 1,
  presets: DEFAULT_PRESETS,
};

export const clampReading = (requestedReadingSize: number) =>
  Math.round(
    Math.min(MAX_READING, Math.max(MIN_READING, requestedReadingSize)) * 10,
  ) / 10;

export const presetsFor = (settings: Settings, presetSurface: PresetSurface): Preset[] =>
  settings.presets.link
    ? settings.presets.selection
    : settings.presets[presetSurface];

export const presetFromKey = (
  pressedKey: string,
  draftText: string,
  availablePresets: Preset[],
) => (draftText.trim() ? undefined : availablePresets[Number(pressedKey) - 1]);

// Only known fields survive: a row written before a removal cannot resurrect it.
const mergeStoredSettings = (storedSettings: Partial<Settings> | undefined): Settings => ({
  theme: storedSettings?.theme === "dark" ? "dark" : "light",
  readingSize: clampReading(
    storedSettings?.readingSize ?? DEFAULT_SETTINGS.readingSize,
  ),
  presets: { ...DEFAULT_PRESETS, ...storedSettings?.presets },
});

const applyToDocument = (currentSettings: Settings) => {
  document.documentElement.dataset.theme = currentSettings.theme;
  document.documentElement.style.setProperty(
    "--db-reading",
    `${(0.875 * currentSettings.readingSize).toFixed(4)}rem`,
  );
};

const settingsStore = createStore<Settings>(DEFAULT_SETTINGS, applyToDocument);

let pendingSettingsWrite: number | undefined;

// Coalesce keystrokes in the preset editor into one write, and say so when the
// write fails: the change is already applied locally and looks saved.
const scheduleSettingsWrite = () => {
  window.clearTimeout(pendingSettingsWrite);
  pendingSettingsWrite = window.setTimeout(() => {
    void apiJson("/settings", "PATCH", settingsStore.get())
      .then((saveResponse) => {
        if (!saveResponse.ok) throw new Error(`HTTP ${saveResponse.status}`);
      })
      .catch(() => toast.error("Could not save settings."));
  }, 250);
};

type ProviderAvailability = { model: boolean; search: boolean };

export async function loadSettings(): Promise<ProviderAvailability | null> {
  try {
    const settingsResponse = await apiFetch("/api/settings");
    if (!settingsResponse.ok) return null;
    const settingsPayload = (await settingsResponse.json()) as {
      settings: Partial<Settings>;
      model?: { configured: boolean };
      search?: { configured: boolean };
    };
    settingsStore.set(mergeStoredSettings(settingsPayload.settings));
    return {
      model: Boolean(settingsPayload.model?.configured),
      search: Boolean(settingsPayload.search?.configured),
    };
  } catch {
    // Offline: defaults are still usable, edits retry on the next write.
    return null;
  }
}

export function resetSettings() {
  window.clearTimeout(pendingSettingsWrite);
  settingsStore.set(DEFAULT_SETTINGS);
}

export function setSettings(settingsPatch: Partial<Settings>) {
  settingsStore.set({ ...settingsStore.get(), ...settingsPatch });
  scheduleSettingsWrite();
}

export const toggleTheme = () =>
  setSettings({ theme: settingsStore.get().theme === "dark" ? "light" : "dark" });

export function useSettings() {
  return useStore(settingsStore);
}
