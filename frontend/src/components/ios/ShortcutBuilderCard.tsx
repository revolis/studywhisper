import { useMemo, useState } from "react";
import { Check, Copy, Link2, Play } from "lucide-react";
import { toast } from "sonner";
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
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { useStudyWhisper } from "@/context/StudyWhisperContext";
import { copyToClipboard } from "@/lib/api";
import type { DeepLinkConfig, QuestionSelectionMode } from "@/types/studywhisper";

export function ShortcutBuilderCard() {
  const {
    authEnabled,
    shortcutToken,
    samples,
    iosLibraryItems,
    getEffectiveBaseUrl,
    unlockMobileAudio,
    applyDeepLink,
  } = useStudyWhisper();

  const [sourceVal, setSourceVal] = useState<string>("");
  const [mode, setMode] = useState<QuestionSelectionMode>("all");
  const [qInput, setQInput] = useState<string>("");
  const [autoplay, setAutoplay] = useState<boolean>(true);
  const [blindMode, setBlindMode] = useState<boolean>(false);
  const [copied, setCopied] = useState<boolean>(false);

  // Choose sensible initial source once saved library or built-in samples load
  const defaultSource = useMemo(() => {
    if (iosLibraryItems.length > 0) return `note:${iosLibraryItems[0].id}`;
    const multi = samples.find((s) => s.id === "multi_question_set");
    if (multi) return `sample:${multi.id}`;
    if (samples.length > 0) return `sample:${samples[0].id}`;
    return "sample:multi_question_set";
  }, [iosLibraryItems, samples]);

  const effectiveSource = sourceVal || defaultSource;

  const { generatedUrl, deepLinkConfig } = useMemo(() => {
    const base = getEffectiveBaseUrl().replace(/\/+$/, "");
    const params = new URLSearchParams();
    const cfg: DeepLinkConfig = {
      tab: "study",
      autoplay,
      blind: blindMode,
    };

    if (effectiveSource.startsWith("note:")) {
      const noteId = effectiveSource.slice(5);
      params.set("note", noteId);
      cfg.note = noteId;
    } else if (effectiveSource.startsWith("sample:")) {
      const sampleId = effectiveSource.slice(7);
      params.set("sample", sampleId);
      cfg.sample = sampleId;
    }

    const trimmedQ = qInput.trim();
    if (mode === "from") {
      params.set("mode", "from");
      cfg.mode = "from";
      if (trimmedQ) {
        params.set("start", trimmedQ);
        cfg.start = trimmedQ;
      }
    } else if (mode === "custom") {
      params.set("mode", "custom");
      cfg.mode = "custom";
      if (trimmedQ) {
        params.set("queue", trimmedQ);
        cfg.queue = trimmedQ;
      }
    } else {
      params.set("mode", "all");
      cfg.mode = "all";
    }

    params.set("tab", "study");
    if (autoplay) params.set("autoplay", "1");
    if (blindMode) params.set("blind", "1");
    if (authEnabled && shortcutToken) {
      params.set("token", shortcutToken);
    }

    return {
      generatedUrl: `${base}/?${params.toString()}`,
      deepLinkConfig: cfg,
    };
  }, [
    effectiveSource,
    mode,
    qInput,
    autoplay,
    blindMode,
    authEnabled,
    shortcutToken,
    getEffectiveBaseUrl,
  ]);

  const handleCopy = async () => {
    const ok = await copyToClipboard(generatedUrl);
    if (ok) {
      setCopied(true);
      toast.success("Shortcut deep-link URL copied");
      window.setTimeout(() => setCopied(false), 1800);
    } else {
      toast.error("Unable to copy URL");
    }
  };

  const handleTestLaunch = () => {
    unlockMobileAudio();
    void applyDeepLink(deepLinkConfig);
  };

  return (
    <Card className="apple-card border-border">
      <CardHeader className="pb-4">
        <div className="flex items-start justify-between gap-2">
          <div className="space-y-1">
            <CardTitle className="flex items-center gap-2 text-base font-semibold tracking-tight">
              <Link2 className="h-4 w-4 text-primary" />
              Shortcut Deep-Link Builder
            </CardTitle>
            <CardDescription className="text-xs leading-relaxed">
              Generate an exact URL for Apple Shortcuts (Open URLs) to launch a note, starting Q#,
              or custom queue in one tap.
            </CardDescription>
          </div>
          <Badge variant="secondary" className="shrink-0 rounded-full text-[11px] font-medium">
            1-Tap Deep Link
          </Badge>
        </div>
      </CardHeader>

      <CardContent className="space-y-4">
        {/* Note / Sample Picker */}
        <div className="space-y-1.5">
          <Label htmlFor="iosBuilderSource" className="text-xs font-medium text-muted-foreground">
            Study Note or Built-in Sample
          </Label>
          <Select value={effectiveSource} onValueChange={setSourceVal}>
            <SelectTrigger id="iosBuilderSource" className="h-10 w-full rounded-xl">
              <SelectValue placeholder="Choose note or sample" />
            </SelectTrigger>
            <SelectContent className="rounded-xl">
              {iosLibraryItems.length > 0 && (
                <SelectGroup>
                  <SelectLabel>Saved Library</SelectLabel>
                  {iosLibraryItems.map((item) => (
                    <SelectItem key={item.id} value={`note:${item.id}`}>
                      {item.menu_label || item.title}
                    </SelectItem>
                  ))}
                </SelectGroup>
              )}
              {samples.length > 0 && (
                <SelectGroup>
                  <SelectLabel>Built-in Samples</SelectLabel>
                  {samples.map((s) => (
                    <SelectItem key={s.id} value={`sample:${s.id}`}>
                      {s.title}
                    </SelectItem>
                  ))}
                </SelectGroup>
              )}
            </SelectContent>
          </Select>
        </div>

        {/* Mode & Optional Q Input */}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label htmlFor="iosBuilderMode" className="text-xs font-medium text-muted-foreground">
              Question Mode
            </Label>
            <Select value={mode} onValueChange={(v) => setMode(v as QuestionSelectionMode)}>
              <SelectTrigger id="iosBuilderMode" className="h-10 w-full rounded-xl">
                <SelectValue />
              </SelectTrigger>
              <SelectContent className="rounded-xl">
                <SelectItem value="all">All Questions</SelectItem>
                <SelectItem value="from">Start From Q#</SelectItem>
                <SelectItem value="custom">Custom Queue (e.g. 5, 7, 13)</SelectItem>
              </SelectContent>
            </Select>
          </div>

          {mode !== "all" && (
            <div className="space-y-1.5">
              <Label
                htmlFor="iosBuilderQInput"
                className="text-xs font-medium text-muted-foreground"
              >
                {mode === "from" ? "Start From Question #" : "Custom Queue Order"}
              </Label>
              <Input
                id="iosBuilderQInput"
                value={qInput}
                onChange={(e) => setQInput(e.target.value)}
                placeholder={mode === "from" ? "e.g. 13 or 3" : "e.g. 5, 7, 13"}
                autoComplete="off"
                className="h-10 rounded-xl"
              />
            </div>
          )}
        </div>

        {/* iOS Grouped Switch Toggles */}
        <div className="ios-grouped-list">
          <div className="ios-grouped-row">
            <Label htmlFor="iosBuilderAutoplay" className="cursor-pointer text-xs font-medium">
              Auto-play on open
            </Label>
            <Switch
              id="iosBuilderAutoplay"
              checked={autoplay}
              onCheckedChange={setAutoplay}
            />
          </div>
          <div className="ios-grouped-row">
            <Label htmlFor="iosBuilderBlind" className="cursor-pointer text-xs font-medium">
              Open Blind Touch Pad
            </Label>
            <Switch
              id="iosBuilderBlind"
              checked={blindMode}
              onCheckedChange={setBlindMode}
            />
          </div>
        </div>

        {/* Live Read-only Monospace URL Preview */}
        <div className="rounded-xl border border-border bg-muted/60 px-3.5 py-2.5 font-mono text-[11px] leading-relaxed break-all text-foreground select-all">
          {generatedUrl}
        </div>

        {/* Actions */}
        <div className="flex flex-col gap-2 sm:flex-row">
          <Button
            type="button"
            className="h-10 flex-1 gap-1.5 rounded-xl text-xs font-semibold"
            onClick={() => void handleCopy()}
          >
            {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
            {copied ? "Copied URL" : "Copy URL"}
          </Button>
          <Button
            type="button"
            variant="outline"
            className="h-10 flex-1 gap-1.5 rounded-xl text-xs font-semibold"
            onClick={handleTestLaunch}
          >
            <Play className="h-3.5 w-3.5" />
            Test Launch
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}
