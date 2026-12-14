import { useState } from "react";
import {
  Check,
  ChevronDown,
  Copy,
  RefreshCw,
  Terminal,
  Zap,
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
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { useStudyWhisper } from "@/context/StudyWhisperContext";
import { copyToClipboard } from "@/lib/api";
import type { ShortcutRecipe } from "@/types/studywhisper";

function RecipeTile({
  recipe,
  isOnline,
  onTest,
}: {
  recipe: ShortcutRecipe;
  isOnline: boolean;
  onTest: (recipe: ShortcutRecipe) => Promise<void>;
}) {
  const [stepsOpen, setStepsOpen] = useState(false);
  const [copiedKey, setCopiedKey] = useState<"url" | "body" | null>(null);
  const [testing, setTesting] = useState(false);

  const method = (recipe.method || "GET").toUpperCase();
  const isPost = method === "POST";

  const handleCopy = async (text: string, key: "url" | "body", label: string) => {
    const ok = await copyToClipboard(text);
    if (ok) {
      setCopiedKey(key);
      toast.success(`${label} copied`);
      window.setTimeout(() => setCopiedKey(null), 1600);
    } else {
      toast.error(`Unable to copy ${label}`);
    }
  };

  const handleTest = async () => {
    setTesting(true);
    try {
      await onTest(recipe);
    } finally {
      setTesting(false);
    }
  };

  return (
    <div className="flex flex-col justify-between gap-3 rounded-2xl border border-border bg-muted/25 p-4">
      <div className="space-y-2.5">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0 space-y-0.5">
            <h4 className="text-sm font-semibold tracking-tight text-foreground">
              {recipe.title}
            </h4>
            {recipe.category && (
              <div className="text-[11px] font-medium text-muted-foreground">
                {recipe.category}
              </div>
            )}
          </div>
          <Badge
            variant="outline"
            className={`shrink-0 rounded-md px-2 py-0.5 font-mono text-[10px] font-semibold ${
              isPost
                ? "border-status-info/30 bg-status-info/10 text-status-info"
                : "border-status-success/30 bg-status-success/10 text-status-success"
            }`}
          >
            {method}
          </Badge>
        </div>

        <p className="text-xs leading-relaxed text-muted-foreground">
          {recipe.description}
        </p>

        {/* Monospace URL box */}
        <div className="rounded-xl border border-border bg-card px-3 py-2 font-mono text-[11px] leading-relaxed break-all text-foreground select-all">
          {recipe.url}
        </div>

        {recipe.params_hint && (
          <p className="text-[11px] leading-relaxed text-muted-foreground">
            {recipe.params_hint}
          </p>
        )}

        {recipe.body && (
          <div className="rounded-xl border border-border/70 bg-muted/60 px-3 py-2 font-mono text-[11px] leading-relaxed break-all text-muted-foreground">
            {recipe.body}
          </div>
        )}
      </div>

      <div className="space-y-2.5">
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-8 gap-1.5 rounded-lg px-2.5 text-xs"
            onClick={() => void handleCopy(recipe.url, "url", "Recipe URL")}
          >
            {copiedKey === "url" ? (
              <Check className="h-3.5 w-3.5 text-status-success" />
            ) : (
              <Copy className="h-3.5 w-3.5" />
            )}
            {copiedKey === "url" ? "Copied" : "Copy URL"}
          </Button>

          {recipe.body && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-8 gap-1.5 rounded-lg px-2.5 text-xs"
              onClick={() => void handleCopy(recipe.body || "", "body", "JSON Body")}
            >
              {copiedKey === "body" ? (
                <Check className="h-3.5 w-3.5 text-status-success" />
              ) : (
                <Terminal className="h-3.5 w-3.5" />
              )}
              {copiedKey === "body" ? "Copied" : "Copy Body"}
            </Button>
          )}

          {recipe.testable && (
            <Button
              type="button"
              size="sm"
              className="h-8 gap-1.5 rounded-lg px-2.5 text-xs"
              disabled={testing || !isOnline}
              onClick={() => void handleTest()}
            >
              <Zap className="h-3.5 w-3.5" />
              {testing ? "Sending..." : "Test Command Now"}
            </Button>
          )}
        </div>

        {recipe.steps && recipe.steps.length > 0 && (
          <Collapsible open={stepsOpen} onOpenChange={setStepsOpen}>
            <CollapsibleTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-7 w-full justify-between rounded-lg px-2 text-[11px] font-medium text-muted-foreground hover:text-foreground"
              >
                <span>Apple Shortcuts Setup ({recipe.steps.length} steps)</span>
                <ChevronDown
                  className={`h-3.5 w-3.5 transition-transform duration-150 ${
                    stepsOpen ? "rotate-180" : ""
                  }`}
                />
              </Button>
            </CollapsibleTrigger>
            <CollapsibleContent className="pt-2">
              <ol className="list-decimal space-y-1.5 rounded-xl border border-border/70 bg-card py-2.5 pr-3 pl-7 text-xs leading-relaxed text-muted-foreground">
                {recipe.steps.map((step, i) => (
                  <li key={i}>{step}</li>
                ))}
              </ol>
            </CollapsibleContent>
          </Collapsible>
        )}
      </div>
    </div>
  );
}

export function RecipesGridCard() {
  const { isOnline, iosRecipes, refreshIosHub, testRemoteRecipe } = useStudyWhisper();
  const [reloading, setReloading] = useState(false);

  const handleReload = async () => {
    setReloading(true);
    try {
      await refreshIosHub();
    } finally {
      setReloading(false);
    }
  };

  return (
    <Card className="apple-card border-border">
      <CardHeader className="pb-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1">
            <CardTitle className="flex items-center gap-2 text-base font-semibold tracking-tight">
              <Zap className="h-4 w-4 text-primary" />
              Ready-to-Build Apple Shortcuts Recipes
            </CardTitle>
            <CardDescription className="text-xs leading-relaxed">
              Every URL uses your active server address automatically. Paste into Apple Shortcuts
              on iPhone 17 — or click Test Command Now to trigger live SSE control.
            </CardDescription>
          </div>
          <div className="flex items-center gap-2">
            <Badge variant="secondary" className="rounded-full text-xs tabular-nums">
              {iosRecipes.length} {iosRecipes.length === 1 ? "recipe" : "recipes"}
            </Badge>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-8 gap-1.5 rounded-xl px-2.5 text-xs"
              disabled={reloading || !isOnline}
              onClick={() => void handleReload()}
            >
              <RefreshCw className={`h-3.5 w-3.5 ${reloading ? "animate-spin" : ""}`} />
              Reload
            </Button>
          </div>
        </div>
      </CardHeader>

      <CardContent>
        {iosRecipes.length === 0 ? (
          <div className="rounded-xl border border-dashed border-border px-4 py-8 text-center text-xs text-muted-foreground">
            {isOnline
              ? "No Apple Shortcuts recipes loaded yet. Click Reload to fetch from server."
              : "Reconnect to the StudyWhisper server to load live Apple Shortcuts recipes."}
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            {iosRecipes.map((recipe) => (
              <RecipeTile
                key={recipe.id}
                recipe={recipe}
                isOnline={isOnline}
                onTest={testRemoteRecipe}
              />
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
