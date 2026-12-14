import { useCallback, useEffect, useState } from "react";
import {
  Activity,
  BookOpenText,
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  Trash2,
} from "lucide-react";
import { toast } from "sonner";
import { LiquidGlassButton } from "@/components/liquid-glass/button";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useStudyWhisper } from "@/context/StudyWhisperContext";
import {
  apiGetGlossary,
  apiGetProviderUsage,
  apiResetFailoverCircuit,
  apiSaveGlossary,
} from "@/lib/api";
import type {
  CredentialsPayload,
  EdgeCircuitStatus,
  ProviderUsageEntry,
  ProviderUsageResponse,
} from "@/types/studywhisper";

type ProvidersSubTab = "keys" | "glossary" | "usage";

const PROVIDER_DISPLAY_META: Record<string, { label: string; isFree?: boolean }> = {
  edge: { label: "Edge Free", isFree: true },
  gemini: { label: "Gemini TTS" },
  azure: { label: "Azure Speech" },
  aws: { label: "AWS Polly" },
};

function formatUsdCost(cost: number, isFree?: boolean): string {
  if (isFree || !Number.isFinite(cost) || cost <= 0) return "$0.00";
  if (cost < 0.01) return `$${cost.toFixed(4)}`;
  return `$${cost.toFixed(2)}`;
}

function SecretInput({
  id,
  value,
  onChange,
  placeholder,
}: {
  id: string;
  value: string;
  onChange: (val: string) => void;
  placeholder: string;
}) {
  const [visible, setVisible] = useState(false);

  return (
    <div className="relative">
      <Input
        id={id}
        type={visible ? "text" : "password"}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        autoComplete="off"
        className="h-9 rounded-xl pr-9 text-xs"
      />
      <Button
        type="button"
        variant="ghost"
        size="icon"
        className="absolute top-0.5 right-0.5 h-8 w-8 rounded-lg text-muted-foreground hover:text-foreground"
        onClick={() => setVisible((prev) => !prev)}
        aria-label={visible ? "Hide key" : "Show key"}
      >
        {visible ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
      </Button>
    </div>
  );
}

export function ProvidersSettingsSection() {
  const { isOnline, providerStatus, saveCredentials } = useStudyWhisper();

  const [subTab, setSubTab] = useState<ProvidersSubTab>("keys");

  // Sub-tab 1: API Keys
  const [geminiKey, setGeminiKey] = useState("");
  const [geminiModelDraft, setGeminiModelDraft] = useState<string | null>(null);
  const [azureKey, setAzureKey] = useState("");
  const [azureRegionDraft, setAzureRegionDraft] = useState<string | null>(null);
  const [awsAccessId, setAwsAccessId] = useState("");
  const [awsSecret, setAwsSecret] = useState("");
  const [awsRegionDraft, setAwsRegionDraft] = useState<string | null>(null);

  // Sub-tab 2: Pronunciation Glossary
  const [glossaryLoaded, setGlossaryLoaded] = useState(false);
  const [useDefaults, setUseDefaults] = useState(true);
  const [defaultTerms, setDefaultTerms] = useState<Record<string, string>>({});
  const [customTerms, setCustomTerms] = useState<Record<string, string>>({});
  const [newTerm, setNewTerm] = useState("");
  const [newPronunciation, setNewPronunciation] = useState("");

  // Sub-tab 3: Cloud Usage & Failover Health
  const [usageData, setUsageData] = useState<ProviderUsageResponse | null>(null);
  const [usageLoaded, setUsageLoaded] = useState(false);
  const [refreshingUsage, setRefreshingUsage] = useState(false);

  const geminiModel =
    geminiModelDraft ?? (providerStatus.gemini?.model || "gemini-2.5-flash-preview-tts");
  const azureRegion = azureRegionDraft ?? (providerStatus.azure?.region || "");
  const awsRegion = awsRegionDraft ?? (providerStatus.aws?.region || "us-east-1");

  useEffect(() => {
    if (!isOnline) return;
    let cancelled = false;

    void apiGetGlossary()
      .then((res) => {
        if (cancelled) return;
        setUseDefaults(res.use_defaults !== false);
        setDefaultTerms(res.defaults || {});
        setCustomTerms(res.custom || {});
        setGlossaryLoaded(true);
      })
      .catch(() => {
        if (!cancelled) setGlossaryLoaded(true);
      });

    void apiGetProviderUsage()
      .then((res) => {
        if (cancelled) return;
        setUsageData(res);
        setUsageLoaded(true);
      })
      .catch(() => {
        if (!cancelled) setUsageLoaded(true);
      });

    return () => {
      cancelled = true;
    };
  }, [isOnline]);

  const refreshUsage = useCallback(async () => {
    if (!navigator.onLine) return;
    setRefreshingUsage(true);
    try {
      const res = await apiGetProviderUsage();
      setUsageData(res);
    } catch {
      toast.error("Could not refresh cloud usage");
    } finally {
      setUsageLoaded(true);
      setRefreshingUsage(false);
    }
  }, []);

  const handleSaveKeys = async () => {
    if (!isOnline) {
      toast.error("Reconnect online to save API keys.");
      return;
    }
    const payload: CredentialsPayload = {};
    if (geminiKey.trim()) payload.gemini_api_key = geminiKey.trim();
    if (geminiModel.trim()) payload.gemini_model = geminiModel.trim();
    if (azureKey.trim()) payload.azure_speech_key = azureKey.trim();
    if (azureRegion.trim()) payload.azure_speech_region = azureRegion.trim();
    if (awsAccessId.trim()) payload.aws_access_key_id = awsAccessId.trim();
    if (awsSecret.trim()) payload.aws_secret_access_key = awsSecret.trim();
    if (awsRegion.trim()) payload.aws_region = awsRegion.trim();

    const ok = await saveCredentials(payload);
    if (ok) {
      setGeminiKey("");
      setAzureKey("");
      setAwsAccessId("");
      setAwsSecret("");
      setGeminiModelDraft(null);
      setAzureRegionDraft(null);
      setAwsRegionDraft(null);
    }
  };

  const handleAddCustomTerm = () => {
    const term = newTerm.trim();
    const spoken = newPronunciation.trim();
    if (!term || !spoken) {
      toast.error("Enter both a term and its spoken pronunciation.");
      return;
    }
    setCustomTerms((prev) => ({ ...prev, [term]: spoken }));
    setNewTerm("");
    setNewPronunciation("");
  };

  const handleRemoveCustomTerm = (term: string) => {
    setCustomTerms((prev) => {
      const next = { ...prev };
      delete next[term];
      return next;
    });
  };

  const handleUpdateCustomTermValue = (term: string, spoken: string) => {
    setCustomTerms((prev) => ({ ...prev, [term]: spoken }));
  };

  const handleSaveGlossary = async () => {
    if (!isOnline) return;
    try {
      const cleaned: Record<string, string> = {};
      for (const [k, v] of Object.entries(customTerms)) {
        const ck = k.trim();
        const cv = v.trim();
        if (ck && cv) cleaned[ck] = cv;
      }
      const saved = await apiSaveGlossary({
        use_defaults: useDefaults,
        custom: cleaned,
      });
      setUseDefaults(saved.use_defaults !== false);
      setDefaultTerms(saved.defaults || {});
      setCustomTerms(saved.custom || {});
      toast.success("Pronunciation glossary saved");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not save glossary");
    }
  };

  const handleResetCircuit = async () => {
    if (!isOnline) return;
    try {
      const res = await apiResetFailoverCircuit();
      setUsageData((prev) =>
        prev
          ? { ...prev, edge_circuit: res.edge_circuit }
          : { month: "", providers: [], edge_circuit: res.edge_circuit },
      );
      toast.success("Edge failover circuit reset");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not reset failover circuit");
    }
  };

  const statusBadge = (configured: boolean | undefined) =>
    configured ? (
      <Badge
        variant="outline"
        className="rounded-full border-status-success/30 bg-status-success/10 text-[11px] font-medium text-status-success"
      >
        Configured
      </Badge>
    ) : (
      <Badge variant="secondary" className="rounded-full text-[11px] font-medium">
        Not set
      </Badge>
    );

  const customEntries = Object.entries(customTerms);
  const defaultEntries = Object.entries(defaultTerms);

  const orderedProviders: ProviderUsageEntry[] = (() => {
    const byName = new Map((usageData?.providers || []).map((p) => [p.provider, p]));
    const keys = ["edge", "gemini", "azure", "aws"];
    for (const k of byName.keys()) {
      if (!keys.includes(k)) keys.push(k);
    }
    return keys.map(
      (provider) =>
        byName.get(provider) ?? {
          provider,
          chars_count: 0,
          clips_count: 0,
          failover_count: 0,
          est_cost_usd: 0,
        },
    );
  })();

  const edgeCircuit: EdgeCircuitStatus | null = usageData?.edge_circuit ?? null;

  return (
    <Card className="apple-card border-border">
      <CardHeader className="pb-3.5">
        <CardTitle className="flex items-center gap-2 text-base font-semibold tracking-tight">
          <KeyRound className="h-4 w-4 text-primary" />
          Voice Providers, Pronunciation &amp; Usage
        </CardTitle>
        <CardDescription className="text-xs leading-relaxed">
          Manage cloud TTS keys, tune spoken academic terms, and monitor monthly character usage.
        </CardDescription>
      </CardHeader>

      <CardContent className="space-y-4">
        <Tabs value={subTab} onValueChange={(v) => setSubTab(v as ProvidersSubTab)}>
          <TabsList className="cupertino-tabs-list grid w-full grid-cols-3">
            <TabsTrigger value="keys" className="cupertino-tabs-trigger gap-1.5 text-xs">
              <KeyRound className="h-3.5 w-3.5" />
              <span>API Keys</span>
            </TabsTrigger>
            <TabsTrigger value="glossary" className="cupertino-tabs-trigger gap-1.5 text-xs">
              <BookOpenText className="h-3.5 w-3.5" />
              <span>Pronunciation</span>
            </TabsTrigger>
            <TabsTrigger value="usage" className="cupertino-tabs-trigger gap-1.5 text-xs">
              <Activity className="h-3.5 w-3.5" />
              <span>Cloud Usage</span>
            </TabsTrigger>
          </TabsList>

          {/* SUB-TAB 1: CLOUD TTS API KEYS */}
          <TabsContent value="keys" className="mt-4 space-y-4 data-[state=inactive]:hidden">
            <p className="text-xs leading-relaxed text-muted-foreground">
              Keys are saved locally in{" "}
              <code className="font-mono text-[11px]">data/config.json</code>. Leave blank to keep
              using 100% Free Edge Neural TTS.
            </p>

            {/* 1. Edge Neural */}
            <div className="rounded-xl border border-border bg-muted/30 p-3.5">
              <div className="flex items-center justify-between gap-2">
                <h4 className="text-xs font-semibold text-foreground">
                  1. Microsoft Edge Neural TTS
                </h4>
                <Badge
                  variant="outline"
                  className="rounded-full border-status-success/30 bg-status-success/10 text-[11px] font-medium text-status-success"
                >
                  Active · Free ($0)
                </Badge>
              </div>
              <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                No API key required. Native Nepali (Hemkala &amp; Sagar) plus crisp English neural
                voices.
              </p>
            </div>

            {/* 2. Google Gemini TTS */}
            <div className="space-y-3 rounded-xl border border-border bg-card p-3.5">
              <div className="flex items-center justify-between gap-2">
                <h4 className="text-xs font-semibold text-foreground">2. Google Gemini TTS</h4>
                {statusBadge(providerStatus.gemini?.configured)}
              </div>
              <p className="text-xs leading-relaxed text-muted-foreground">
                Prompt-guided soft, gentle speaking tone in both English and Nepali.
              </p>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="space-y-1">
                  <Label htmlFor="settingsKeyGemini" className="text-[11px] text-muted-foreground">
                    Gemini API Key
                  </Label>
                  <SecretInput
                    id="settingsKeyGemini"
                    value={geminiKey}
                    onChange={setGeminiKey}
                    placeholder={providerStatus.gemini?.masked_key || "AIza..."}
                  />
                </div>
                <div className="space-y-1">
                  <Label
                    htmlFor="settingsModelGemini"
                    className="text-[11px] text-muted-foreground"
                  >
                    TTS Model
                  </Label>
                  <Input
                    id="settingsModelGemini"
                    value={geminiModel}
                    onChange={(e) => setGeminiModelDraft(e.target.value)}
                    className="h-9 rounded-xl text-xs"
                  />
                </div>
              </div>
            </div>

            {/* 3. Microsoft Azure AI Speech */}
            <div className="space-y-3 rounded-xl border border-border bg-card p-3.5">
              <div className="flex items-center justify-between gap-2">
                <h4 className="text-xs font-semibold text-foreground">
                  3. Microsoft Azure AI Speech
                </h4>
                {statusBadge(providerStatus.azure?.configured)}
              </div>
              <p className="text-xs leading-relaxed text-muted-foreground">
                Official SSML with genuine gentle English style plus native Nepali (500k free
                chars/month).
              </p>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="space-y-1">
                  <Label htmlFor="settingsKeyAzure" className="text-[11px] text-muted-foreground">
                    Azure Speech Key
                  </Label>
                  <SecretInput
                    id="settingsKeyAzure"
                    value={azureKey}
                    onChange={setAzureKey}
                    placeholder={providerStatus.azure?.masked_key || "Subscription key"}
                  />
                </div>
                <div className="space-y-1">
                  <Label
                    htmlFor="settingsRegionAzure"
                    className="text-[11px] text-muted-foreground"
                  >
                    Region
                  </Label>
                  <Input
                    id="settingsRegionAzure"
                    value={azureRegion}
                    onChange={(e) => setAzureRegionDraft(e.target.value)}
                    placeholder="e.g. centralindia or eastus"
                    className="h-9 rounded-xl text-xs"
                  />
                </div>
              </div>
            </div>

            {/* 4. Amazon Polly */}
            <div className="space-y-3 rounded-xl border border-border bg-card p-3.5">
              <div className="flex items-center justify-between gap-2">
                <h4 className="text-xs font-semibold text-foreground">
                  4. Amazon Polly (AWS Credits)
                </h4>
                {statusBadge(providerStatus.aws?.configured)}
              </div>
              <p className="text-xs leading-relaxed text-muted-foreground">
                Generative &amp; Neural English voices (Ruth, Danielle, Kajal). Automatically pairs
                with your Nepali fallback voice.
              </p>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="space-y-1">
                  <Label htmlFor="settingsKeyAwsId" className="text-[11px] text-muted-foreground">
                    AWS Access Key ID
                  </Label>
                  <SecretInput
                    id="settingsKeyAwsId"
                    value={awsAccessId}
                    onChange={setAwsAccessId}
                    placeholder={providerStatus.aws?.masked_key || "AKIA..."}
                  />
                </div>
                <div className="space-y-1">
                  <Label
                    htmlFor="settingsKeyAwsSecret"
                    className="text-[11px] text-muted-foreground"
                  >
                    AWS Secret Access Key
                  </Label>
                  <SecretInput
                    id="settingsKeyAwsSecret"
                    value={awsSecret}
                    onChange={setAwsSecret}
                    placeholder="Secret key"
                  />
                </div>
                <div className="space-y-1 sm:col-span-2">
                  <Label htmlFor="settingsRegionAws" className="text-[11px] text-muted-foreground">
                    AWS Region
                  </Label>
                  <Input
                    id="settingsRegionAws"
                    value={awsRegion}
                    onChange={(e) => setAwsRegionDraft(e.target.value)}
                    placeholder="us-east-1"
                    className="h-9 rounded-xl text-xs"
                  />
                </div>
              </div>
            </div>

            <div className="flex justify-end pt-1">
              <LiquidGlassButton
                material="tinted"
                size="md"
                icon={<Save className="h-4 w-4" />}
                iconPosition="start"
                disabled={!isOnline}
                onClick={handleSaveKeys}
                pendingAnnouncement="Saving API keys"
                className="rounded-xl bg-primary text-primary-foreground shadow-xs"
              >
                Save Keys
              </LiquidGlassButton>
            </div>
          </TabsContent>

          {/* SUB-TAB 2: ACADEMIC PRONUNCIATION GLOSSARY */}
          <TabsContent value="glossary" className="mt-4 space-y-4 data-[state=inactive]:hidden">
            {!isOnline ? (
              <p className="rounded-xl border border-dashed border-border px-4 py-6 text-center text-xs text-muted-foreground">
                Reconnect online to edit your pronunciation glossary.
              </p>
            ) : !glossaryLoaded ? (
              <div className="flex items-center justify-center gap-2 py-8 text-xs text-muted-foreground">
                <Loader2 className="h-4 w-4 animate-spin text-primary" />
                <span>Loading glossary...</span>
              </div>
            ) : (
              <>
                <div className="space-y-2.5 rounded-xl border border-border bg-muted/30 p-3.5">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0 space-y-0.5">
                      <Label
                        htmlFor="settingsGlossaryDefaultsSwitch"
                        className="cursor-pointer text-xs font-semibold text-foreground"
                      >
                        Built-in Academic Terms (MkIS, WACC, NPV, NEPSE, Rs., रू.)
                      </Label>
                      <p className="text-[11px] leading-snug text-muted-foreground">
                        Applied only when speaking audio — your written notes stay unchanged.
                      </p>
                    </div>
                    <Switch
                      id="settingsGlossaryDefaultsSwitch"
                      checked={useDefaults}
                      onCheckedChange={setUseDefaults}
                      className="mt-0.5 shrink-0"
                    />
                  </div>

                  {defaultEntries.length > 0 && (
                    <div
                      className={`flex flex-wrap gap-1.5 pt-1 transition-opacity ${
                        useDefaults ? "opacity-100" : "opacity-45"
                      }`}
                    >
                      {defaultEntries.map(([term, spoken]) => (
                        <span
                          key={term}
                          className="inline-flex items-center gap-1 rounded-lg border border-border/70 bg-background/80 px-2 py-0.5 text-[11px] text-muted-foreground"
                        >
                          <span className="font-medium text-foreground">{term}</span>
                          <span aria-hidden="true">→</span>
                          <span>{spoken}</span>
                        </span>
                      ))}
                    </div>
                  )}
                </div>

                {/* Add Custom Term Form */}
                <div className="space-y-2 rounded-xl border border-border bg-card p-3.5">
                  <Label className="text-xs font-semibold text-foreground">Add Custom Term</Label>
                  <div className="flex flex-col gap-2 sm:flex-row">
                    <Input
                      value={newTerm}
                      onChange={(e) => setNewTerm(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          handleAddCustomTerm();
                        }
                      }}
                      placeholder="Term (e.g. EBITDA)"
                      aria-label="Custom term"
                      className="h-9 rounded-xl text-xs sm:w-36"
                    />
                    <Input
                      value={newPronunciation}
                      onChange={(e) => setNewPronunciation(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          handleAddCustomTerm();
                        }
                      }}
                      placeholder="Spoken as (e.g. E-bit-dah)"
                      aria-label="Spoken pronunciation"
                      className="h-9 flex-1 rounded-xl text-xs"
                    />
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      onClick={handleAddCustomTerm}
                      className="h-9 shrink-0 gap-1 rounded-xl px-3 text-xs font-medium"
                    >
                      <Plus className="h-3.5 w-3.5" />
                      <span>Add</span>
                    </Button>
                  </div>
                </div>

                {/* Custom Terms List */}
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                      Custom Terms
                    </span>
                    <Badge variant="secondary" className="rounded-full text-[11px] tabular-nums">
                      {customEntries.length}
                    </Badge>
                  </div>

                  {customEntries.length === 0 ? (
                    <p className="rounded-xl border border-dashed border-border px-4 py-4 text-center text-xs text-muted-foreground">
                      No custom pronunciations yet. Add subject acronyms or Nepali/English terms
                      above.
                    </p>
                  ) : (
                    <div className="space-y-2">
                      {customEntries.map(([term, spoken]) => (
                        <div
                          key={term}
                          className="flex items-center gap-2 rounded-xl border border-border bg-card px-3 py-2"
                        >
                          <span className="min-w-[76px] max-w-[120px] truncate text-xs font-semibold text-foreground">
                            {term}
                          </span>
                          <span className="text-xs text-muted-foreground" aria-hidden="true">
                            →
                          </span>
                          <Input
                            value={spoken}
                            onChange={(e) => handleUpdateCustomTermValue(term, e.target.value)}
                            aria-label={`Pronunciation for ${term}`}
                            className="h-8 flex-1 rounded-lg text-xs"
                          />
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon-xs"
                            onClick={() => handleRemoveCustomTerm(term)}
                            aria-label={`Remove ${term}`}
                            className="h-8 w-8 shrink-0 rounded-lg text-muted-foreground hover:bg-destructive/12 hover:text-destructive"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </Button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <div className="flex justify-end pt-1">
                  <LiquidGlassButton
                    material="tinted"
                    size="md"
                    icon={<Save className="h-4 w-4" />}
                    iconPosition="start"
                    disabled={!isOnline}
                    onClick={handleSaveGlossary}
                    pendingAnnouncement="Saving pronunciation glossary"
                    className="rounded-xl bg-primary text-primary-foreground shadow-xs"
                  >
                    Save Glossary
                  </LiquidGlassButton>
                </div>
              </>
            )}
          </TabsContent>

          {/* SUB-TAB 3: CLOUD USAGE & FAILOVER HEALTH */}
          <TabsContent value="usage" className="mt-4 space-y-4 data-[state=inactive]:hidden">
            {!isOnline ? (
              <p className="rounded-xl border border-dashed border-border px-4 py-6 text-center text-xs text-muted-foreground">
                Reconnect online to inspect monthly voice usage and failover circuit health.
              </p>
            ) : !usageLoaded && !usageData ? (
              <div className="flex items-center justify-center gap-2 py-8 text-xs text-muted-foreground">
                <Loader2 className="h-4 w-4 animate-spin text-primary" />
                <span>Loading usage metrics...</span>
              </div>
            ) : (
              <>
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                      Monthly Usage
                    </span>
                    {usageData?.month && (
                      <Badge
                        variant="secondary"
                        className="rounded-full text-[11px] font-medium tabular-nums"
                      >
                        {usageData.month}
                      </Badge>
                    )}
                  </div>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    disabled={refreshingUsage}
                    onClick={() => void refreshUsage()}
                    aria-label="Refresh cloud usage"
                    className="h-7 w-7 rounded-lg text-muted-foreground hover:text-foreground"
                  >
                    <RefreshCw
                      className={refreshingUsage ? "h-3.5 w-3.5 animate-spin" : "h-3.5 w-3.5"}
                    />
                  </Button>
                </div>

                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                  {orderedProviders.map((entry) => {
                    const meta = PROVIDER_DISPLAY_META[entry.provider] ?? {
                      label: entry.provider.toUpperCase(),
                    };
                    return (
                      <div
                        key={entry.provider}
                        data-usage-provider={entry.provider}
                        className="space-y-1.5 rounded-xl border border-border bg-card p-3.5"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-semibold text-foreground">
                            {meta.label}
                          </span>
                          <Badge
                            variant={meta.isFree ? "outline" : "secondary"}
                            className={
                              meta.isFree
                                ? "rounded-full border-status-success/30 bg-status-success/10 text-[11px] font-semibold tabular-nums text-status-success"
                                : "rounded-full text-[11px] font-semibold tabular-nums"
                            }
                          >
                            {formatUsdCost(entry.est_cost_usd, meta.isFree)}
                          </Badge>
                        </div>
                        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[11px] tabular-nums text-muted-foreground">
                          <span>{entry.chars_count.toLocaleString()} chars</span>
                          <span>·</span>
                          <span>{entry.clips_count.toLocaleString()} clips</span>
                          {entry.failover_count > 0 && (
                            <>
                              <span>·</span>
                              <span className="font-medium text-status-warning">
                                {entry.failover_count} failover
                                {entry.failover_count === 1 ? "" : "s"}
                              </span>
                            </>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>

                {edgeCircuit && (
                  <div
                    data-edge-circuit-card
                    className="space-y-3 rounded-xl border border-border bg-muted/35 p-3.5"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="space-y-0.5">
                        <h4 className="text-xs font-semibold text-foreground">
                          Edge Failover Circuit Health
                        </h4>
                        <p className="text-[11px] text-muted-foreground tabular-nums">
                          Recent Edge failures: {edgeCircuit.recent_failures} /{" "}
                          {edgeCircuit.threshold}
                        </p>
                      </div>
                      {edgeCircuit.is_open ? (
                        <Badge
                          variant="outline"
                          className="rounded-full border-status-warning/35 bg-status-warning/12 text-[11px] font-medium tabular-nums text-status-warning"
                        >
                          Cooldown active (
                          {Math.max(1, Math.ceil(edgeCircuit.cooldown_remaining_sec))}s)
                        </Badge>
                      ) : (
                        <Badge
                          variant="outline"
                          className="rounded-full border-status-success/30 bg-status-success/10 text-[11px] font-medium text-status-success"
                        >
                          Healthy
                        </Badge>
                      )}
                    </div>

                    <LiquidGlassButton
                      material="clear"
                      size="sm"
                      icon={<RotateCcw className="h-3.5 w-3.5" />}
                      iconPosition="start"
                      disabled={!isOnline}
                      onClick={handleResetCircuit}
                      pendingAnnouncement="Resetting failover circuit"
                      className="h-9 w-full rounded-xl text-xs"
                    >
                      Reset Failover Circuit
                    </LiquidGlassButton>
                  </div>
                )}
              </>
            )}
          </TabsContent>
        </Tabs>
      </CardContent>
    </Card>
  );
}
