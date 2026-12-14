import { useMemo, useState } from "react";
import {
  Monitor,
  Moon,
  SlidersHorizontal,
  Sun,
  Volume2,
} from "lucide-react";
import { LiquidGlassButton } from "@/components/liquid-glass/button";
import { PrepCooldownControl } from "@/components/modals/PrepCooldownControl";
import { Badge } from "@/components/ui/badge";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import { Slider } from "@/components/ui/slider";
import { Switch } from "@/components/ui/switch";
import { useStudyWhisper } from "@/context/StudyWhisperContext";
import {
  repeatCountBadgeText,
  resolveEffectiveAudioQuality,
  speedLabel,
} from "@/lib/preferences";
import { cn } from "@/lib/utils";
import type {
  AdvanceMode,
  AudioQualityPref,
  ProviderName,
  StudyMode,
  ThemePreference,
} from "@/types/studywhisper";

const THEME_CARDS: {
  value: ThemePreference;
  label: string;
  hint: string;
  icon: typeof Sun;
}[] = [
  { value: "light", label: "Light", hint: "Daytime clarity", icon: Sun },
  { value: "dark", label: "Dark OLED", hint: "True black night", icon: Moon },
  { value: "system", label: "System", hint: "Match device", icon: Monitor },
];

const REPEAT_OPTIONS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10] as const;

const PROVIDER_SHORT_LABELS: Record<ProviderName, string> = {
  edge: "Edge Free",
  gemini: "Gemini TTS",
  azure: "Azure Speech",
  aws: "AWS Polly",
};

export function GeneralSettingsSection() {
  const {
    theme,
    setTheme,
    isOnline,
    prefs,
    updatePrefs,
    voiceCatalog,
    providerStatus,
    testVoiceSample,
    openSettingsSection,
  } = useStudyWhisper();

  const [testingLang, setTestingLang] = useState<"en" | "ne" | null>(null);

  const effQuality = useMemo(
    () => resolveEffectiveAudioQuality(prefs.audioQualityMode),
    [prefs.audioQualityMode],
  );

  const enVoices = voiceCatalog[prefs.provider]?.en || [];
  const neProvider: ProviderName =
    prefs.provider === "aws" ? prefs.nepaliFallback : prefs.provider;
  const neVoices = voiceCatalog[neProvider]?.ne || [];

  const hasCurrentEnVoice = enVoices.some((v) => v.id === prefs.voiceEn);
  const hasCurrentNeVoice = neVoices.some((v) => v.id === prefs.voiceNe);

  const activeProviderReady =
    prefs.provider === "edge" || Boolean(providerStatus[prefs.provider]?.configured);

  const handleTestVoice = async (lang: "en" | "ne") => {
    setTestingLang(lang);
    try {
      await testVoiceSample(lang);
    } finally {
      setTestingLang(null);
    }
  };

  return (
    <div className="space-y-5">
      {/* 1. Appearance */}
      <Card className="apple-card border-border">
        <CardHeader className="pb-3.5">
          <CardTitle className="text-base font-semibold tracking-tight">Appearance</CardTitle>
          <CardDescription className="text-xs leading-relaxed">
            Choose Light, True OLED Dark for late-night revision, or follow your device theme.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <div className="grid grid-cols-3 gap-2.5" role="radiogroup" aria-label="Appearance theme">
            {THEME_CARDS.map((opt) => {
              const Icon = opt.icon;
              const active = theme === opt.value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  onClick={() => setTheme(opt.value)}
                  className={cn(
                    "flex flex-col items-start gap-1 rounded-xl border px-3 py-2.5 text-left transition-all active:scale-[0.98]",
                    active
                      ? "border-primary/50 bg-primary/10 ring-1 ring-primary/25"
                      : "border-border bg-muted/30 hover:bg-muted/60",
                  )}
                >
                  <div className="flex w-full items-center justify-between gap-1">
                    <Icon
                      className={cn(
                        "h-4 w-4",
                        active ? "text-primary" : "text-muted-foreground",
                      )}
                    />
                    {active && (
                      <span className="h-1.5 w-1.5 rounded-full bg-primary" aria-hidden="true" />
                    )}
                  </div>
                  <div className="text-xs font-semibold text-foreground">{opt.label}</div>
                  <div className="text-[11px] leading-tight text-muted-foreground">{opt.hint}</div>
                </button>
              );
            })}
          </div>
        </CardContent>
      </Card>

      {/* 2. Default Dictation & Pacing */}
      <Card className="apple-card border-border">
        <CardHeader className="pb-3.5">
          <div className="flex items-start justify-between gap-2">
            <div className="space-y-1">
              <CardTitle className="flex items-center gap-2 text-base font-semibold tracking-tight">
                <SlidersHorizontal className="h-4 w-4 text-primary" />
                Default Dictation &amp; Pacing
              </CardTitle>
              <CardDescription className="text-xs leading-relaxed">
                Global defaults for new notes and live playback. Per-note overrides live in each
                note&apos;s Settings sheet.
              </CardDescription>
            </div>
          </div>
        </CardHeader>

        <CardContent className="space-y-4">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="genStudyMode" className="text-xs font-medium text-foreground">
                Default Study Mode
              </Label>
              <Select
                value={prefs.studyMode}
                onValueChange={(v) => updatePrefs({ studyMode: v as StudyMode })}
              >
                <SelectTrigger
                  id="genStudyMode"
                  className="h-9 w-full rounded-xl border-border/80 bg-muted/35 text-xs"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent className="rounded-xl">
                  <SelectItem value="understand_and_dictate" className="rounded-lg text-xs">
                    Understand First + Dictate
                  </SelectItem>
                  <SelectItem value="direct_chunk" className="rounded-lg text-xs">
                    Direct Chunk Dictation
                  </SelectItem>
                  <SelectItem value="listen_only" className="rounded-lg text-xs">
                    Listen-Only Revision
                  </SelectItem>
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <Label htmlFor="genRepeatCount" className="text-xs font-medium text-foreground">
                  Default Chunk Repeat
                </Label>
                <Badge variant="secondary" className="px-2 py-0 text-[10px] font-medium tabular-nums">
                  {repeatCountBadgeText(prefs.chunkRepeatCount)}
                </Badge>
              </div>
              <Select
                value={String(prefs.chunkRepeatCount)}
                disabled={prefs.studyMode === "listen_only"}
                onValueChange={(v) => {
                  const n = Number(v);
                  updatePrefs({ chunkRepeatCount: n, softAutoRepeat: n > 1 });
                }}
              >
                <SelectTrigger
                  id="genRepeatCount"
                  className="h-9 w-full rounded-xl border-border/80 bg-muted/35 text-xs"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent className="rounded-xl">
                  {REPEAT_OPTIONS.map((n) => (
                    <SelectItem key={n} value={String(n)} className="rounded-lg text-xs">
                      {n === 1
                        ? "1× — Say once (no repeat)"
                        : n === 3
                          ? "3× — Say + 2 soft repeats (Default)"
                          : `${n}× — Say + ${n - 1} soft ${n - 1 === 1 ? "repeat" : "repeats"}`}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <Label className="text-xs font-medium text-foreground">Default Writing Pace</Label>
              <span className="text-[11px] font-medium text-primary tabular-nums">
                {speedLabel(prefs.writingSpeed)}
              </span>
            </div>
            <Slider
              min={0.5}
              max={2.0}
              step={0.1}
              value={[prefs.writingSpeed]}
              aria-label="Default writing pause speed"
              onValueChange={([v]) => {
                if (typeof v === "number") updatePrefs({ writingSpeed: v });
              }}
              className="py-1"
            />
            <div className="flex justify-between text-[10px] text-muted-foreground tabular-nums">
              <span>0.5x Slower</span>
              <span>1.0x Balanced</span>
              <span>2.0x Faster</span>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="genAdvanceMode" className="text-xs font-medium text-foreground">
                Pause Control
              </Label>
              <Select
                value={prefs.advanceMode}
                onValueChange={(v) => updatePrefs({ advanceMode: v as AdvanceMode })}
              >
                <SelectTrigger
                  id="genAdvanceMode"
                  className="h-9 w-full rounded-xl border-border/80 bg-muted/35 text-xs"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent className="rounded-xl">
                  <SelectItem value="auto" className="rounded-lg text-xs">
                    Hands-Free Auto Pauses
                  </SelectItem>
                  <SelectItem value="manual" className="rounded-lg text-xs">
                    Tap / Spacebar to Advance
                  </SelectItem>
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <Label htmlFor="genAudioQuality" className="text-xs font-medium text-foreground">
                  Audio Quality / Data Saver
                </Label>
                <Badge variant="secondary" className="px-2 py-0 text-[10px] font-medium tabular-nums">
                  {effQuality === "low_data" ? "48 kbps" : "96 kbps"}
                </Badge>
              </div>
              <Select
                value={prefs.audioQualityMode}
                onValueChange={(v) => updatePrefs({ audioQualityMode: v as AudioQualityPref })}
              >
                <SelectTrigger
                  id="genAudioQuality"
                  className="h-9 w-full rounded-xl border-border/80 bg-muted/35 text-xs"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent className="rounded-xl">
                  <SelectItem value="auto" className="rounded-lg text-xs">
                    Auto (Smart Data Saver)
                  </SelectItem>
                  <SelectItem value="low_data" className="rounded-lg text-xs">
                    Low Data (48 kbps · School)
                  </SelectItem>
                  <SelectItem value="standard" className="rounded-lg text-xs">
                    Standard (96 kbps · Hi-Fi)
                  </SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <Label
                htmlFor="genBetweenQuestionPause"
                className="text-xs font-medium text-foreground"
              >
                Pause Between Questions
              </Label>
              <span className="text-[10.5px] text-muted-foreground">Works offline</span>
            </div>
            <Select
              value={String(prefs.betweenQuestionPauseSec ?? 0)}
              onValueChange={(v) => updatePrefs({ betweenQuestionPauseSec: Number(v) })}
            >
              <SelectTrigger
                id="genBetweenQuestionPause"
                className="h-9 w-full rounded-xl border-border/80 bg-muted/35 text-xs"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent className="rounded-xl">
                <SelectItem value="0" className="rounded-lg text-xs">
                  Off (Immediate)
                </SelectItem>
                <SelectItem value="5" className="rounded-lg text-xs">
                  5s (Page turn)
                </SelectItem>
                <SelectItem value="10" className="rounded-lg text-xs">
                  10s (Heading &amp; line)
                </SelectItem>
                <SelectItem value="-1" className="rounded-lg text-xs">
                  Tap to continue (Manual)
                </SelectItem>
              </SelectContent>
            </Select>
          </div>

          <div className="flex items-start justify-between gap-3 rounded-xl border border-border/80 bg-muted/35 px-3.5 py-2.5">
            <div className="min-w-0 space-y-0.5">
              <Label
                htmlFor="genDictateQuestionText"
                className="cursor-pointer text-xs font-medium text-foreground"
              >
                Dictate Question Text
              </Label>
              <p className="text-[11px] leading-snug text-muted-foreground">
                Turn OFF if your printed past paper is beside you — announces &ldquo;Question N.
                Write Answer.&rdquo; and skips reading the prompt (~15–20% faster).
              </p>
            </div>
            <Switch
              id="genDictateQuestionText"
              checked={prefs.dictateQuestionText !== false}
              onCheckedChange={(checked) => updatePrefs({ dictateQuestionText: checked })}
              className="mt-0.5 shrink-0"
            />
          </div>

          <PrepCooldownControl
            idPrefix="generalSettingsPrep"
            enabled={prefs.prepCooldownEnabled}
            durationSec={prefs.prepCooldownSec}
            onEnabledChange={(checked) => updatePrefs({ prepCooldownEnabled: checked })}
            onDurationChange={(sec) => updatePrefs({ prepCooldownSec: sec })}
          />

          <Separator />

          {/* Default Voices */}
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h4 className="text-xs font-semibold text-foreground">Default Voices</h4>
                <p className="text-[11px] text-muted-foreground">
                  Default: Neerja EN · Hemkala नेपाली
                </p>
              </div>
              <button
                type="button"
                onClick={() => openSettingsSection("providers")}
                className="rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <Badge
                  variant="secondary"
                  className="gap-1.5 px-2.5 py-0.5 text-[11px] font-medium hover:bg-accent"
                >
                  <span
                    className={cn(
                      "h-1.5 w-1.5 rounded-full",
                      activeProviderReady ? "bg-status-success" : "bg-status-warning",
                    )}
                  />
                  {PROVIDER_SHORT_LABELS[prefs.provider]}
                </Badge>
              </button>
            </div>

            <div className="space-y-2.5">
              <div className="space-y-1">
                <Label htmlFor="genVoiceEn" className="text-[11px] text-muted-foreground">
                  English Voice
                </Label>
                <div className="flex items-center gap-2">
                  <Select
                    value={prefs.voiceEn}
                    onValueChange={(v) => updatePrefs({ voiceEn: v }, { invalidateAudio: true })}
                  >
                    <SelectTrigger
                      id="genVoiceEn"
                      className="h-9 min-w-0 flex-1 rounded-xl border-border/80 bg-muted/35 text-xs"
                    >
                      <SelectValue placeholder="Select English voice" />
                    </SelectTrigger>
                    <SelectContent className="rounded-xl">
                      {!hasCurrentEnVoice && prefs.voiceEn && (
                        <SelectItem value={prefs.voiceEn} className="rounded-lg text-xs">
                          {prefs.voiceEn}
                        </SelectItem>
                      )}
                      {enVoices.map((voice) => (
                        <SelectItem key={voice.id} value={voice.id} className="rounded-lg text-xs">
                          {voice.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <LiquidGlassButton
                    material="clear"
                    size="sm"
                    icon={<Volume2 className="h-3.5 w-3.5" />}
                    iconPosition="start"
                    disabled={!isOnline || testingLang !== null}
                    onClick={() => handleTestVoice("en")}
                    pendingAnnouncement="Testing English voice"
                    aria-label="Test English voice"
                    className="h-9 rounded-xl px-3.5 text-xs"
                  >
                    Test
                  </LiquidGlassButton>
                </div>
              </div>

              <div className="space-y-1">
                <div className="flex items-center gap-2">
                  <Label htmlFor="genVoiceNe" className="text-[11px] text-muted-foreground">
                    Nepali Voice (नेपाली)
                  </Label>
                  {prefs.provider === "aws" && (
                    <Badge variant="outline" className="px-1.5 py-0 text-[10px] font-normal">
                      via {PROVIDER_SHORT_LABELS[prefs.nepaliFallback]}
                    </Badge>
                  )}
                </div>
                <div className="flex items-center gap-2">
                  <Select
                    value={prefs.voiceNe}
                    onValueChange={(v) => updatePrefs({ voiceNe: v }, { invalidateAudio: true })}
                  >
                    <SelectTrigger
                      id="genVoiceNe"
                      className="h-9 min-w-0 flex-1 rounded-xl border-border/80 bg-muted/35 text-xs"
                    >
                      <SelectValue placeholder="Select Nepali voice" />
                    </SelectTrigger>
                    <SelectContent className="rounded-xl">
                      {!hasCurrentNeVoice && prefs.voiceNe && (
                        <SelectItem value={prefs.voiceNe} className="rounded-lg text-xs">
                          {prefs.voiceNe}
                        </SelectItem>
                      )}
                      {neVoices.map((voice) => (
                        <SelectItem key={voice.id} value={voice.id} className="rounded-lg text-xs">
                          {voice.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <LiquidGlassButton
                    material="clear"
                    size="sm"
                    icon={<Volume2 className="h-3.5 w-3.5" />}
                    iconPosition="start"
                    disabled={!isOnline || testingLang !== null}
                    onClick={() => handleTestVoice("ne")}
                    pendingAnnouncement="Testing Nepali voice"
                    aria-label="Test Nepali voice"
                    className="h-9 rounded-xl px-3.5 text-xs"
                  >
                    Test
                  </LiquidGlassButton>
                </div>
              </div>
            </div>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
