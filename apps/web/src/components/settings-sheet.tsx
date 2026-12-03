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
  type Surface,
} from "@/lib/settings";

const SURFACES: { value: Surface; label: string }[] = [
  { value: "selection", label: "Selection" },
  { value: "followUp", label: "Follow-up" },
];

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="db-setting-row">
      <span className="db-setting-label">{label}</span>
      <div className="flex items-center gap-1">{children}</div>
    </div>
  );
}

function PresetEditor() {
  const settings = useSettings();
  const [tab, setTab] = useState<Surface>("selection");
  // Linked sets are one list: edit either tab and both move together.
  const linked = settings.presets.link;
  const list = linked ? settings.presets.selection : settings.presets[tab];

  const save = (next: Preset[]) =>
    setSettings({
      presets: linked
        ? { ...settings.presets, selection: next, followUp: next }
        : { ...settings.presets, [tab]: next },
    });
  const edit = (index: number, patch: Partial<Preset>) =>
    save(list.map((preset, at) => (at === index ? { ...preset, ...patch } : preset)));

  return (
    <div className="space-y-2">
      <div className="flex gap-1">
        {SURFACES.map((item) => (
          <Button
            key={item.value}
            data-testid={`preset-tab-${item.value}`}
            size="xs"
            variant={tab === item.value ? "default" : "outline"}
            onClick={() => setTab(item.value)}
          >
            {item.label}
          </Button>
        ))}
      </div>

      {list.map((preset, index) => (
        <div key={index} className="db-preset-row">
          <Input
            aria-label="Preset label"
            data-testid={`preset-label-${tab}-${index}`}
            value={preset.label}
            onChange={(event) => edit(index, { label: event.target.value })}
            className="h-7 w-28 text-xs"
          />
          <Input
            aria-label="Preset instruction"
            data-testid={`preset-instruction-${tab}-${index}`}
            value={preset.instruction}
            onChange={(event) => edit(index, { instruction: event.target.value })}
            className="h-7 flex-1 text-xs"
          />
          <Button
            aria-label="Remove preset"
            data-testid={`preset-remove-${tab}-${index}`}
            size="xs"
            variant="ghost"
            onClick={() => save(list.filter((_, at) => at !== index))}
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
          onClick={() => save([...list, { label: "New", instruction: "Ask about this differently." }])}
        >
          + Add preset
        </Button>
        <Button
          data-testid="preset-reset"
          size="xs"
          variant="ghost"
          onClick={() => save(DEFAULT_PRESETS[linked ? "selection" : tab])}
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
          onChange={(event) => setSettings({ presets: { ...settings.presets, link: event.target.checked } })}
        />
      </label>
    </div>
  );
}

type ProviderKind = "model" | "search";
type ProviderField = "baseUrl" | "model" | "apiKey";

const EMPTY_FORM: Record<ProviderField, string> = { baseUrl: "", model: "", apiKey: "" };
const PROVIDER_FIELDS: {
  key: ProviderField;
  testId: string;
  type: "url" | "text" | "password";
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
  { key: "apiKey", testId: "api-key", type: "password", label: "API key", placeholder: "sk-…" },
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
  const [form, setForm] = useState(EMPTY_FORM);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [replacingKey, setReplacingKey] = useState(false);
  const configured = Boolean(provider?.configured);
  const showKey = !configured || replacingKey;

  // The stored values are the starting point; a save or a reload re-seeds them.
  useEffect(() => {
    setForm({ baseUrl: provider?.baseUrl ?? "", model: provider?.model ?? "", apiKey: "" });
    setReplacingKey(false);
  }, [provider]);

  const save = async (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      const response = await apiJson(`/settings/${kind}`, "POST", form);
      const data = (await response.json().catch(() => ({}))) as {
        provider?: ProviderSummary;
        error?: string;
      };
      if (!response.ok || !data.provider) {
        setError(data.error ?? "Could not verify the endpoint");
        return;
      }
      onSaved(data.provider);
    } catch {
      setError("Could not reach the server");
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={save} className="mt-3 space-y-2">
      {PROVIDER_FIELDS.filter((field) => field.key !== "apiKey" || showKey).map((field) => (
        <label key={field.key} className="block">
          <span className="mb-1 block text-[11px] font-medium text-foreground">{field.label}</span>
          <Input
            data-testid={`${kind}-${field.testId}`}
            type={field.type}
            required={field.key !== "apiKey"}
            autoFocus={field.key === "apiKey" && replacingKey}
            autoComplete={field.key === "apiKey" ? "off" : undefined}
            placeholder={field.placeholder}
            value={form[field.key]}
            onChange={(event) => setForm({ ...form, [field.key]: event.target.value })}
            className="h-8 text-xs"
          />
        </label>
      ))}
      {configured && !replacingKey && (
        <div>
          <span className="mb-1 block text-[11px] font-medium text-foreground">API key</span>
          <div className="flex items-center justify-between gap-2 rounded-md border bg-card px-2 py-1">
            <span data-testid={`${kind}-key-saved`} className="text-[11px] text-muted-foreground">
              Saved · never shown
            </span>
            <Button
              type="button"
              data-testid={`${kind}-key-replace`}
              size="xs"
              variant="outline"
              onClick={() => setReplacingKey(true)}
            >
              Replace
            </Button>
          </div>
        </div>
      )}
      {error && (
        <p data-testid={`${kind}-error`} role="alert" className="break-words text-xs text-destructive">
          {error}
        </p>
      )}
      <Button data-testid={`${kind}-save`} size="xs" disabled={busy}>
        {busy ? "Verifying…" : "Verify & save"}
      </Button>
    </form>
  );
}

export function SettingsSheet({
  open,
  onClose,
  user,
  onSignOut,
  onModelSaved,
  push,
}: {
  open: boolean;
  onClose: () => void;
  user: { id: string; email: string };
  onSignOut: (notice?: string) => void;
  onModelSaved?: () => void;
  push: PushController;
}) {
  const settings = useSettings();
  const [providers, setProviders] = useState<Partial<Record<ProviderKind, ProviderSummary>>>({});
  const [openSections, setOpenSections] = useState<string[]>(["appearance"]);
  const installSteps = INSTALL_STEPS[detectInstallOs()];

  // One read per open. A missing model opens Providers so the fix is visible.
  useEffect(() => {
    if (!open) return;
    setOpenSections(["appearance"]);
    void apiFetch("/api/settings")
      .then((response) => response.json())
      .then((data: Record<ProviderKind, ProviderSummary>) => {
        setProviders({ model: data.model, search: data.search });
        if (!data.model?.configured) {
          setOpenSections((current) =>
            current.includes("providers") ? current : [...current, "providers"],
          );
        }
      })
      .catch(() => undefined);
  }, [open]);

  return (
    <Sheet open={open} onOpenChange={(next) => !next && onClose()}>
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
            value={openSections}
            onValueChange={setOpenSections}
            className="space-y-1"
          >
            <AccordionItem value="appearance">
              <AccordionTrigger data-testid="settings-section-appearance">Appearance</AccordionTrigger>
              <AccordionContent>
                <Row label="Theme">
                  {(["light", "dark"] as const).map((theme) => (
                    <Button
                      key={theme}
                      data-testid={`theme-${theme}`}
                      size="xs"
                      variant={settings.theme === theme ? "default" : "outline"}
                      className="capitalize"
                      onClick={() => setSettings({ theme })}
                    >
                      {theme}
                    </Button>
                  ))}
                </Row>
                <Row label={`Reading size · ${settings.readingSize.toFixed(1)}×`}>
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
                </Row>
              </AccordionContent>
            </AccordionItem>

            <AccordionItem value="asking">
              <AccordionTrigger data-testid="settings-section-asking">Asking</AccordionTrigger>
              <AccordionContent>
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
                        <Badge
                          data-testid={`${kind}-status`}
                          className={
                            providers[kind]?.configured
                              ? "bg-emerald-600 text-white"
                              : kind === "model"
                                ? "bg-red-600 text-white"
                                : "bg-amber-500 text-black"
                          }
                        >
                          {providers[kind]?.configured ? "Registered" : "Not registered"}
                        </Badge>
                      </div>
                      <p className="mt-1 text-xs leading-snug text-muted-foreground">{purpose}</p>
                      <ProviderForm
                        kind={kind}
                        provider={providers[kind]}
                        onSaved={(next) => {
                          setProviders((current) => ({ ...current, [kind]: next }));
                          if (kind === "model") onModelSaved?.();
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
                  <InstallSteps steps={installSteps} />
                </div>
              </AccordionContent>
            </AccordionItem>

            <AccordionItem value="account">
              <AccordionTrigger data-testid="settings-section-account">Account</AccordionTrigger>
              <AccordionContent>
                <Row label="Email">
                  <span data-testid="account-email" className="text-xs text-muted-foreground">
                    {user.email}
                  </span>
                </Row>
                <Row label="Session">
                  <Button data-testid="sign-out" size="xs" variant="outline" onClick={() => onSignOut()}>
                    Sign out
                  </Button>
                </Row>
              </AccordionContent>
            </AccordionItem>
          </Accordion>
        </div>

        <footer className="db-sheet-foot">BurrowAI {__APP_VERSION__}</footer>
      </SheetContent>
    </Sheet>
  );
}
