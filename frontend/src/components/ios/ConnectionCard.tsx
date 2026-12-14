import { useState } from "react";
import {
  Check,
  Copy,
  Eye,
  EyeOff,
  KeyRound,
  Link2,
  Loader2,
  QrCode,
  RefreshCw,
  RotateCcw,
  Save,
  Smartphone,
  WifiOff,
} from "lucide-react";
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
import { Separator } from "@/components/ui/separator";
import { useStudyWhisper } from "@/context/StudyWhisperContext";
import { copyToClipboard } from "@/lib/api";

export function ConnectionCard() {
  const {
    isOnline,
    authEnabled,
    authenticated,
    shortcutToken,
    remoteConnected,
    networkConfig,
    qrCacheBuster,
    refreshQr,
    refreshIosHub,
    savePublicBaseUrl,
    getEffectiveBaseUrl,
  } = useStudyWhisper();

  const [draftPublicUrl, setDraftPublicUrl] = useState<string | null>(null);
  const publicUrlInput = draftPublicUrl ?? (networkConfig.public_base_url || "");
  const [savingUrl, setSavingUrl] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [copiedUrl, setCopiedUrl] = useState(false);
  const [copiedToken, setCopiedToken] = useState(false);
  const [showToken, setShowToken] = useState(false);

  const activeUrl = getEffectiveBaseUrl();
  const canLoadQr = isOnline && (!authEnabled || authenticated);
  const hasCustomPublicUrl = Boolean((networkConfig.public_base_url || "").trim());

  const handleCopyUrl = async () => {
    const ok = await copyToClipboard(activeUrl);
    if (ok) {
      setCopiedUrl(true);
      toast.success("Server URL copied");
      window.setTimeout(() => setCopiedUrl(false), 1800);
    } else {
      toast.error("Unable to copy URL");
    }
  };

  const handleCopyToken = async () => {
    if (!shortcutToken) return;
    const ok = await copyToClipboard(shortcutToken);
    if (ok) {
      setCopiedToken(true);
      toast.success("Shortcut secret token copied");
      window.setTimeout(() => setCopiedToken(false), 1800);
    } else {
      toast.error("Unable to copy token");
    }
  };

  const handleRefresh = async () => {
    setRefreshing(true);
    try {
      refreshQr();
      await refreshIosHub();
    } finally {
      setRefreshing(false);
    }
  };

  const handleSaveUrl = async () => {
    setSavingUrl(true);
    try {
      const ok = await savePublicBaseUrl(publicUrlInput.trim());
      if (ok) setDraftPublicUrl(null);
    } finally {
      setSavingUrl(false);
    }
  };

  const handleResetLan = async () => {
    setSavingUrl(true);
    try {
      setDraftPublicUrl("");
      const ok = await savePublicBaseUrl("");
      if (ok) setDraftPublicUrl(null);
    } finally {
      setSavingUrl(false);
    }
  };

  const maskedToken = shortcutToken
    ? `${shortcutToken.slice(0, 4)}${"•".repeat(Math.max(8, shortcutToken.length - 4))}`
    : "";

  return (
    <Card className="apple-card border-border">
      <CardHeader className="pb-4">
        <div className="flex items-start justify-between gap-2">
          <div className="space-y-1">
            <CardTitle className="flex items-center gap-2 text-base font-semibold tracking-tight">
              <Smartphone className="h-4 w-4 text-primary" />
              iPhone 17 Connection
            </CardTitle>
            <CardDescription className="text-xs leading-relaxed">
              Live SSE shortcut bridge and anywhere-access URL for Safari &amp; Apple Shortcuts.
            </CardDescription>
          </div>

          {!isOnline ? (
            <Badge
              variant="outline"
              className="shrink-0 gap-1.5 rounded-full border-border bg-muted/60 px-2.5 py-0.5 text-[11px] font-medium text-muted-foreground"
            >
              <WifiOff className="h-3 w-3" />
              Offline
            </Badge>
          ) : remoteConnected ? (
            <Badge
              variant="outline"
              className="shrink-0 gap-1.5 rounded-full border-status-success/30 bg-status-success/10 px-2.5 py-0.5 text-[11px] font-medium text-status-success"
            >
              <span className="h-1.5 w-1.5 rounded-full bg-status-success" />
              Shortcut Ready
            </Badge>
          ) : (
            <Badge
              variant="outline"
              className="shrink-0 gap-1.5 rounded-full border-status-warning/30 bg-status-warning/10 px-2.5 py-0.5 text-[11px] font-medium text-status-warning"
            >
              <span className="h-1.5 w-1.5 rounded-full bg-status-warning" />
              Reconnecting
            </Badge>
          )}
        </div>
      </CardHeader>

      <CardContent className="space-y-4">
        {/* Compact QR + Active URL Row */}
        <div className="flex flex-col items-center gap-4 sm:flex-row sm:items-start">
          <div className="inline-flex shrink-0 items-center justify-center rounded-2xl border border-border/60 bg-white p-2.5 shadow-xs">
            {canLoadQr ? (
              <img
                src={`/api/network/qr?t=${qrCacheBuster}`}
                alt="Scan to open StudyWhisper on iPhone 17"
                width={136}
                height={136}
                className="h-34 w-34 rounded-lg object-contain"
              />
            ) : (
              <div className="flex h-34 w-34 flex-col items-center justify-center gap-1.5 rounded-lg bg-neutral-100 text-neutral-500">
                <QrCode className="h-8 w-8 opacity-60" />
                <span className="px-2 text-center text-[11px] font-medium">
                  {!isOnline ? "Offline" : "Locked"}
                </span>
              </div>
            )}
          </div>

          <div className="min-w-0 flex-1 space-y-2.5 text-center sm:text-left">
            <div className="space-y-1">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                Active iPhone Server URL
              </div>
              <div className="truncate rounded-xl border border-border bg-muted/60 px-3 py-2 font-mono text-xs text-foreground">
                {activeUrl || "Detecting URL..."}
              </div>
            </div>

            <div className="flex flex-wrap justify-center gap-2 sm:justify-start">
              <Button
                type="button"
                size="sm"
                className="h-8 gap-1.5 rounded-xl px-3 text-xs font-medium"
                onClick={() => void handleCopyUrl()}
              >
                {copiedUrl ? (
                  <Check className="h-3.5 w-3.5" />
                ) : (
                  <Copy className="h-3.5 w-3.5" />
                )}
                {copiedUrl ? "Copied" : "Copy URL"}
              </Button>

              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-8 gap-1.5 rounded-xl px-3 text-xs font-medium"
                disabled={refreshing || !isOnline}
                onClick={() => void handleRefresh()}
              >
                <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? "animate-spin" : ""}`} />
                Refresh
              </Button>
            </div>

            <p className="text-xs leading-relaxed text-muted-foreground">
              {hasCustomPublicUrl
                ? "Using your custom public / Tailscale URL across all QR codes and Apple Shortcuts."
                : "Home Wi-Fi LAN ready. Add a Tailscale, Cloudflare Tunnel, or HTTPS domain below for cellular access."}
            </p>
          </div>
        </div>

        {/* Conditional Shortcut Secret Token (visible only when PIN auth is enabled & token returned) */}
        {authEnabled && shortcutToken && (
          <div className="space-y-2 rounded-xl border border-status-warning/30 bg-status-warning/8 p-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
                <KeyRound className="h-3.5 w-3.5 text-status-warning" />
                Apple Shortcut Secret Token
              </span>
              <Badge
                variant="secondary"
                className="rounded-full text-[11px] font-medium text-muted-foreground"
              >
                Auto-embedded in URLs
              </Badge>
            </div>
            <div className="flex items-center gap-2">
              <div className="min-w-0 flex-1 truncate rounded-lg border border-border bg-card px-3 py-1.5 font-mono text-xs text-foreground">
                {showToken ? shortcutToken : maskedToken}
              </div>
              <Button
                type="button"
                variant="outline"
                size="icon"
                className="h-8 w-8 shrink-0 rounded-lg"
                onClick={() => setShowToken((prev) => !prev)}
                aria-label={showToken ? "Hide shortcut token" : "Reveal shortcut token"}
              >
                {showToken ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
              </Button>
              <Button
                type="button"
                size="sm"
                className="h-8 shrink-0 gap-1.5 rounded-lg px-2.5 text-xs"
                onClick={() => void handleCopyToken()}
              >
                {copiedToken ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                {copiedToken ? "Copied" : "Copy"}
              </Button>
            </div>
          </div>
        )}

        <Separator />

        {/* Custom Public Server URL */}
        <div className="space-y-2">
          <Label
            htmlFor="publicBaseUrlInput"
            className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground"
          >
            <Link2 className="h-3.5 w-3.5" />
            Custom Server URL (Tailscale / Cloudflare Tunnel / Public Domain)
          </Label>
          <div className="flex flex-col gap-2 sm:flex-row">
            <Input
              id="publicBaseUrlInput"
              type="url"
              value={publicUrlInput}
              onChange={(e) => setDraftPublicUrl(e.target.value)}
              placeholder="https://study.yourdomain.com or http://100.x.y.z:8765"
              autoComplete="off"
              className="h-9 flex-1 rounded-xl font-mono text-xs"
            />
            <div className="flex gap-2">
              <Button
                type="button"
                size="sm"
                className="h-9 flex-1 gap-1.5 rounded-xl px-3 text-xs sm:flex-initial"
                disabled={savingUrl || !isOnline}
                onClick={() => void handleSaveUrl()}
              >
                {savingUrl ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Save className="h-3.5 w-3.5" />
                )}
                Save URL
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-9 gap-1.5 rounded-xl px-3 text-xs"
                disabled={savingUrl || !isOnline || (!hasCustomPublicUrl && !publicUrlInput.trim())}
                onClick={() => void handleResetLan()}
                title="Revert to local Wi-Fi LAN IP"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                Reset LAN
              </Button>
            </div>
          </div>
        </div>
      </CardContent>
    </Card>
  );
}
