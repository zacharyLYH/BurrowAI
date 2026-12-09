import { useEffect, useState, type ReactNode, type SubmitEvent } from "react";
import type { Preset, ProviderSummary } from "@burrowai/types";
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "@/components/ui/accordion";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Sheet, SheetClose, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { INSTALL_STEPS, InstallSteps, detectInstallOs } from "@/components/install";
import { PushSettings, type PushController } from "@/components/push";
import { apiFetch, apiJson } from "@/lib/api";
import {
  DEFAULT_PRESETS,
  MAX_READING,
  MIN_READING,
  clampReading,
  setSettings,
  useSettings,
  type PresetSurface,
} from "@/lib/settings";

const SURFACES: { value: PresetSurface; label: string }[] = [
  { value: "selection", label: "Selection" },
  { value: "followUp", label: "Follow-up" },
];

function SettingRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="db-setting-row">
      <span className="db-setting-label">{label}</span>
      <div className="flex items-center gap-1">{children}</div>
    </div>
  );
}

function PresetEditor() {
  const settings = useSettings();
  const [editedSurface, setEditedSurface] = useState<PresetSurface>("selection");
  // Linked sets are one list: edit either tab and both move together.
  const setsAreLinked = settings.presets.link;
  const presetList = setsAreLinked
    ? settings.presets.selection
    : settings.presets[editedSurface];

  const savePresets = (nextPresets: Preset[]) =>
    setSettings({
      presets: setsAreLinked
        ? { ...settings.presets, selection: nextPresets, followUp: nextPresets }
        : { ...settings.presets, [editedSurface]: nextPresets },
    });
  const editPresetAt = (presetIndex: number, presetPatch: Partial<Preset>) =>
    savePresets(
      presetList.map((preset, currentIndex) =>
        currentIndex === presetIndex ? { ...preset, ...presetPatch } : preset,
      ),
    );

  return (
    <div className="space-y-2">
      <div className="flex gap-1">
        {SURFACES.map((surfaceTab) => (
          <Button
            key={surfaceTab.value}
            data-testid={`preset-tab-${surfaceTab.value}`}
            size="xs"
            variant={editedSurface === surfaceTab.value ? "default" : "outline"}
            onClick={() => setEditedSurface(surfaceTab.value)}
          >
            {surfaceTab.label}
          </Button>
        ))}
      </div>

      {presetList.map((preset, presetIndex) => (
        <div key={presetIndex} className="db-preset-row">
          <Input
            aria-label="Preset label"
            data-testid={`preset-label-${editedSurface}-${presetIndex}`}
            value={preset.label}
            onChange={(changeEvent) =>
              editPresetAt(presetIndex, { label: changeEvent.target.value })
            }
            className="h-7 w-28 text-xs"
          />
          <Input
            aria-label="Preset instruction"
            data-testid={`preset-instruction-${editedSurface}-${presetIndex}`}
            value={preset.instruction}
            onChange={(changeEvent) =>
              editPresetAt(presetIndex, { instruction: changeEvent.target.value })
            }
            className="h-7 flex-1 text-xs"
          />
          <Button
            aria-label="Remove preset"
            data-testid={`preset-remove-${editedSurface}-${presetIndex}`}
            size="xs"
            variant="ghost"
            onClick={() =>
              savePresets(presetList.filter((_, currentIndex) => currentIndex !== presetIndex))
            }
          >
            ×
          </Button>
        </div>
      ))}

      <div className="flex items-center justify-between">
        <Button
          data-testid="preset-add"
          size="xs"
          variant="outline"
          onClick={() =>
            savePresets([
              ...presetList,
              { label: "New", instruction: "Ask about this differently." },
            ])
          }
        >
          + Add preset
        </Button>
        <Button
          data-testid="preset-reset"
          size="xs"
          variant="ghost"
          onClick={() =>
            savePresets(DEFAULT_PRESETS[setsAreLinked ? "selection" : editedSurface])
          }
        >
          Reset set
        </Button>
      </div>

      <label className="db-setting-row cursor-pointer">
        <span className="db-setting-label">Link sets</span>
        <input
          type="checkbox"
          data-testid="preset-link"
          checked={settings.presets.link}
          onChange={(changeEvent) =>
            setSettings({ presets: { ...settings.presets, link: changeEvent.target.checked } })
          }
        />
      </label>
    </div>
  );
}

type ProviderKind = "model" | "search" | "tts";
type ProviderField = "baseUrl" | "model" | "apiKey";

const EMPTY_FORM: Record<ProviderField, string> = { baseUrl: "", model: "", apiKey: "" };
const PROVIDER_FIELDS: {
  key: Exclude<ProviderField, "apiKey">;
  testId: string;
  type: "url" | "text";
  label: string;
  placeholder: string;
}[] = [
  {
    key: "baseUrl",
    testId: "base-url",
    type: "url",
    label: "Base URL",
    placeholder: "https://openrouter.ai/api/v1",
  },
  { key: "model", testId: "model", type: "text", label: "Model", placeholder: "Model name" },
];

// Two providers, one shape. The copy says what each one is for; the model is
// required, search is not.
const PROVIDERS: { kind: ProviderKind; title: string; purpose: string }[] = [
  {
    kind: "model",
    title: "Language model",
    purpose: "Writes every answer, title and follow-up question. Required to ask.",
  },
  {
    kind: "search",
    title: "Web search",
    purpose: "Optional. Finds pages the model can cite as evidence in its answers.",
  },
  {
    kind: "tts",
    title: "Speech",
    purpose:
      "Optional. Turns this burrow into a short two-host podcast. Any OpenAI-compatible speech endpoint works.",
  },
];

// Model and search are separate providers: verify each with a small prompt,
// then store it encrypted on the user row. A saved provider fills the form in
// plain text; the key is write-only, so it is either kept or replaced.
function ProviderForm({
  kind,
  provider,
  onSaved,
}: {
  kind: ProviderKind;
  provider?: ProviderSummary;
  onSaved: (status: ProviderSummary) => void;
}) {
  const [providerFields, setProviderFields] = useState(EMPTY_FORM);
  const [saveError, setSaveError] = useState("");
  const [isVerifying, setIsVerifying] = useState(false);
  const [isReplacingKey, setIsReplacingKey] = useState(false);
  const isConfigured = Boolean(provider?.configured);
  const isEditingKey = !isConfigured || isReplacingKey;

  useEffect(() => {
    setProviderFields({
      baseUrl: provider?.baseUrl ?? "",
      // Speech has a sensible default model; the field still accepts any name.
      model: provider?.model ?? (kind === "tts" ? "kokoro" : ""),
      apiKey: "",
    });
    setIsReplacingKey(false);
  }, [provider]);

  const verifyAndSaveProvider = async (submitEvent: SubmitEvent<HTMLFormElement>) => {
    submitEvent.preventDefault();
    setIsVerifying(true);
    setSaveError("");
    try {
      const saveResponse = await apiJson(`/settings/${kind}`, "POST", providerFields);
      const savePayload = (await saveResponse.json().catch(() => ({}))) as {
        provider?: ProviderSummary;
        error?: string;
      };
      if (!saveResponse.ok || !savePayload.provider) {
        setSaveError(savePayload.error ?? "Could not verify the endpoint");
        return;
      }
      onSaved(savePayload.provider);
    } catch {
      setSaveError("Could not reach the server");
    } finally {
      setIsVerifying(false);
    }
  };

  return (
    <form onSubmit={verifyAndSaveProvider} className="mt-3 space-y-2">
      {PROVIDER_FIELDS.map((fieldSpec) => (
        <label key={fieldSpec.key} className="block">
          <span className="mb-1 block text-[11px] font-medium text-foreground">
            {fieldSpec.label}
          </span>
          <Input
            data-testid={`${kind}-${fieldSpec.testId}`}
            type={fieldSpec.type}
            required
            placeholder={fieldSpec.placeholder}
            value={providerFields[fieldSpec.key]}
            onChange={(changeEvent) =>
              setProviderFields({ ...providerFields, [fieldSpec.key]: changeEvent.target.value })
            }
            className="h-8 text-xs"
          />
        </label>
      ))}
      <label className="block">
        <span className="mb-1 block text-[11px] font-medium text-foreground">API key</span>
        {isConfigured && !isEditingKey ? (
          <div className="flex items-center justify-between gap-2 rounded-md border bg-card px-2 py-1">
            <span data-testid={`${kind}-key-saved`} className="text-[11px] text-muted-foreground">
              Saved · never shown
            </span>
            <Button
              type="button"
              data-testid={`${kind}-key-replace`}
              size="xs"
              variant="outline"
              onClick={() => setIsReplacingKey(true)}
            >
              Replace
            </Button>
          </div>
        ) : (
          <Input
            data-testid={`${kind}-api-key`}
            type="password"
            autoFocus={isReplacingKey}
            autoComplete="off"
            placeholder="sk-…"
            value={providerFields.apiKey}
            onChange={(changeEvent) =>
              setProviderFields({ ...providerFields, apiKey: changeEvent.target.value })
            }
            className="h-8 text-xs"
          />
        )}
      </label>
      {saveError && (
        <p data-testid={`${kind}-error`} role="alert" className="break-words text-xs text-destructive">
          {saveError}
        </p>
      )}
      <Button data-testid={`${kind}-save`} size="xs" disabled={isVerifying}>
        {isVerifying ? "Verifying…" : "Verify & save"}
      </Button>
    </form>
  );
}

export function SettingsSheet({
  open,
  onClose,
  initialSection,
  user,
  onSignOut,
  onModelSaved,
  onSpeechSaved,
  onExport,
  canExport,
  push,
}: {
  open: boolean;
  onClose: () => void;
  initialSection?: string;
  user: { id: string; email: string };
  onSignOut: (notice?: string) => void;
  onModelSaved?: () => void;
  onSpeechSaved?: () => void;
  onExport: () => void;
  canExport: boolean;
  push: PushController;
}) {
  const settings = useSettings();
  const [providerSummaries, setProviderSummaries] = useState<
    Partial<Record<ProviderKind, ProviderSummary>>
  >({});
  const [expandedSections, setExpandedSections] = useState<string[]>([]);
  const [isProviderStatusUnavailable, setIsProviderStatusUnavailable] = useState(false);
  const installStepsForOs = INSTALL_STEPS[detectInstallOs()];

  // Everything starts collapsed, except Providers when the model is missing or
  // Catch up sent the user here to add speech.
  useEffect(() => {
    if (!open) return;
    setExpandedSections(initialSection ? [initialSection] : []);
    setIsProviderStatusUnavailable(false);
    void apiFetch("/api/settings")
      .then((settingsResponse) => {
        if (!settingsResponse.ok) throw new Error(`HTTP ${settingsResponse.status}`);
        return settingsResponse.json();
      })
      .then((settingsPayload: Record<ProviderKind, ProviderSummary>) => {
        setProviderSummaries({
          model: settingsPayload.model,
          search: settingsPayload.search,
          tts: settingsPayload.tts,
        });
        if (!settingsPayload.model?.configured && !initialSection) {
          setExpandedSections(["providers"]);
        }
      })
      // Unknown is not the same as unconfigured: never claim a provider is
      // missing when the read itself failed, and open the section that says so.
      .catch(() => {
        setIsProviderStatusUnavailable(true);
        setExpandedSections(["providers"]);
      });
  }, [open, initialSection]);

  // Arriving from Catch up should land on the speech form, not the section top.
  useEffect(() => {
    if (!open || initialSection !== "providers") return;
    const timer = window.setTimeout(() => {
      document.querySelector('[data-testid="tts-provider"]')?.scrollIntoView({ block: "center" });
    }, 150);
    return () => window.clearTimeout(timer);
  }, [open, initialSection, expandedSections]);

  return (
    <Sheet open={open} onOpenChange={(nextOpen) => !nextOpen && onClose()}>
      <SheetContent data-testid="settings" aria-describedby={undefined} aria-label="Settings" onDismiss={onClose}>
        <header className="db-sheet-head">
          <SheetTitle className="text-sm font-semibold">Settings</SheetTitle>
          <SheetClose asChild>
            <Button aria-label="Close settings" data-testid="close-settings" size="xs" variant="ghost">
              ×
            </Button>
          </SheetClose>
        </header>

        <div className="db-sheet-body">
          <Accordion
            type="multiple"
            value={expandedSections}
            onValueChange={setExpandedSections}
            className="space-y-1"
          >
            <AccordionItem value="appearance">
              <AccordionTrigger data-testid="settings-section-appearance">Appearance</AccordionTrigger>
              <AccordionContent>
                <SettingRow label="Theme">
                  {(["light", "dark"] as const).map((themeName) => (
                    <Button
                      key={themeName}
                      data-testid={`theme-${themeName}`}
                      size="xs"
                      variant={settings.theme === themeName ? "default" : "outline"}
                      className="capitalize"
                      onClick={() => setSettings({ theme: themeName })}
                    >
                      {themeName}
                    </Button>
                  ))}
                </SettingRow>
                <SettingRow label={`Reading size · ${settings.readingSize.toFixed(1)}×`}>
                  <Button
                    aria-label="Decrease reading size"
                    data-testid="reading-down"
                    size="xs"
                    variant="outline"
                    onClick={() =>
                      setSettings({ readingSize: clampReading(settings.readingSize - 0.1) })
                    }
                  >
                    −
                  </Button>
                  <Button
                    aria-label="Reset reading size"
                    data-testid="reading-reset"
                    size="xs"
                    variant="ghost"
                    onClick={() => setSettings({ readingSize: 1 })}
                  >
                    1.0×
                  </Button>
                  <Button
                    aria-label="Increase reading size"
                    data-testid="reading-up"
                    size="xs"
                    variant="outline"
                    disabled={settings.readingSize >= MAX_READING}
                    onClick={() =>
                      setSettings({ readingSize: clampReading(settings.readingSize + 0.1) })
                    }
                  >
                    +
                  </Button>
                  <span className="db-hint">
                    {MIN_READING}–{MAX_READING}
                  </span>
                </SettingRow>
              </AccordionContent>
            </AccordionItem>

            <AccordionItem value="asking">
              <AccordionTrigger data-testid="settings-section-asking">Asking</AccordionTrigger>
              <AccordionContent>
                <p
                  data-testid="presets-help"
                  className="mb-2 text-xs leading-snug text-muted-foreground"
                >
                  A preset is a saved prompt. On the canvas, it gets added to the instructions to
                  steer the AI. Add or edit them to steer it your way.
                  <br />
                  <strong className="font-medium text-foreground">Selection</strong> presets appear
                  when you highlight text.{" "}
                  <strong className="font-medium text-foreground">Follow-up</strong> presets appear
                  under an answer. With an empty ask box, press a preset's number. Link sets keeps
                  both lists the same.
                </p>
                <PresetEditor />
              </AccordionContent>
            </AccordionItem>

            <AccordionItem value="providers" data-testid="settings-providers">
              <AccordionTrigger data-testid="settings-section-providers">Providers</AccordionTrigger>
              <AccordionContent>
                <div className="space-y-3">
                  {PROVIDERS.map(({ kind, title, purpose }) => (
                    <section
                      key={kind}
                      data-testid={`${kind}-provider`}
                      className="rounded-lg border bg-muted/20 p-3"
                    >
                      <div className="flex items-center justify-between gap-2">
                        {/* Not an h3: the sheet styles every h3 as muted uppercase. */}
                        <div className="text-sm font-semibold text-foreground">{title}</div>
                        {isProviderStatusUnavailable ? (
                          <span
                            data-testid={`${kind}-status`}
                            className="text-[11px] text-muted-foreground"
                          >
                            Status unavailable
                          </span>
                        ) : (
                          <Badge
                            data-testid={`${kind}-status`}
                            className={
                              providerSummaries[kind]?.configured
                                ? "bg-emerald-600 text-white"
                                : kind === "model"
                                  ? "bg-red-600 text-white"
                                  : "bg-amber-500 text-black"
                            }
                          >
                            {providerSummaries[kind]?.configured
                              ? "Registered"
                              : "Not registered"}
                          </Badge>
                        )}
                      </div>
                      <p className="mt-1 text-xs leading-snug text-muted-foreground">{purpose}</p>
                      <ProviderForm
                        kind={kind}
                        provider={providerSummaries[kind]}
                        onSaved={(savedProvider) => {
                          setProviderSummaries((currentProviders) => ({
                            ...currentProviders,
                            [kind]: savedProvider,
                          }));
                          if (kind === "model") onModelSaved?.();
                          if (kind === "tts") onSpeechSaved?.();
                        }}
                      />
                    </section>
                  ))}
                </div>
              </AccordionContent>
            </AccordionItem>

            <AccordionItem value="notifications">
              <AccordionTrigger data-testid="settings-section-notifications">
                Notifications
              </AccordionTrigger>
              <AccordionContent>
                <PushSettings push={push} />
              </AccordionContent>
            </AccordionItem>

            <AccordionItem value="install">
              <AccordionTrigger data-testid="settings-section-install">Install</AccordionTrigger>
              <AccordionContent>
                <p className="db-hint">
                  Add BurrowAI to your home screen. Your browser handles the install.
                </p>
                <div data-testid="install-steps">
                  <InstallSteps steps={installStepsForOs} />
                </div>
              </AccordionContent>
            </AccordionItem>

            <AccordionItem value="export">
              <AccordionTrigger data-testid="settings-section-export">Export</AccordionTrigger>
              <AccordionContent>
                <SettingRow label="Document">
                  <Button
                    aria-label="Export as HTML"
                    data-testid="export"
                    size="xs"
                    variant="outline"
                    disabled={!canExport}
                    onClick={onExport}
                  >
                    Export as HTML
                  </Button>
                </SettingRow>
                <p className="db-hint">Download a standalone HTML document.</p>
              </AccordionContent>
            </AccordionItem>

            <AccordionItem value="account">
              <AccordionTrigger data-testid="settings-section-account">Account</AccordionTrigger>
              <AccordionContent>
                <SettingRow label="Email">
                  <span data-testid="account-email" className="text-xs text-muted-foreground">
                    {user.email}
                  </span>
                </SettingRow>
                <SettingRow label="Session">
                  <Button data-testid="sign-out" size="xs" variant="outline" onClick={() => onSignOut()}>
                    Sign out
                  </Button>
                </SettingRow>
              </AccordionContent>
            </AccordionItem>
          </Accordion>
        </div>

        <footer className="db-sheet-foot">BurrowAI {__APP_VERSION__}</footer>
      </SheetContent>
    </Sheet>
  );
}
