import type { DeepLinkConfig, SettingsSectionId } from "@/types/studywhisper";

const VALID_SETTINGS_SECTIONS = new Set<SettingsSectionId>([
  "general",
  "providers",
  "iphone",
  "storage",
]);

export function parseDeepLinkParams(search = window.location.search): DeepLinkConfig | null {
  const params = new URLSearchParams(search);
  const note = params.get("note") || "";
  const sample = params.get("sample") || "";
  const mode = params.get("mode") || "";
  const start = params.get("start") || params.get("start_question") || "";
  const queue = params.get("queue") || params.get("expression") || "";
  const jump = params.get("jump") || "";
  const rawTab = (params.get("tab") || "").trim().toLowerCase();
  const rawSection = (params.get("section") || "").trim().toLowerCase();

  // Map legacy ?tab=ios -> Settings (iPhone Hub) and ?tab=export -> Notes so old Shortcuts never break
  let tab = rawTab;
  let section: SettingsSectionId | undefined = VALID_SETTINGS_SECTIONS.has(
    rawSection as SettingsSectionId,
  )
    ? (rawSection as SettingsSectionId)
    : undefined;
  if (rawTab === "ios") {
    tab = "settings";
    section = section ?? "iphone";
  } else if (rawTab === "export") {
    tab = "prepare";
  }

  const blind = params.get("blind") === "1" || params.get("blind") === "true";
  const autoplay = params.get("autoplay") === "1" || params.get("autoplay") === "true";

  const rawWrap = params.get("wrap");
  const wrap =
    rawWrap === "1" || rawWrap === "true"
      ? true
      : rawWrap === "0" || rawWrap === "false"
        ? false
        : undefined;

  const rawPrep = params.get("prep");
  let prep: number | undefined;
  if (rawPrep !== null && rawPrep.trim() !== "") {
    const n = Number(rawPrep);
    if (Number.isFinite(n) && n >= 0) {
      prep = Math.round(n);
    }
  }

  const rawRepeat = params.get("repeat");
  let repeat: number | undefined;
  if (rawRepeat !== null && rawRepeat.trim() !== "") {
    const n = Math.round(Number(rawRepeat));
    if (Number.isFinite(n) && n >= 1 && n <= 10) {
      repeat = n;
    }
  }

  const hasAnyParam = Boolean(
    note ||
      sample ||
      mode ||
      start ||
      queue ||
      jump ||
      tab ||
      section ||
      blind ||
      autoplay ||
      wrap !== undefined ||
      prep !== undefined ||
      repeat !== undefined,
  );
  if (!hasAnyParam) return null;

  return {
    note,
    sample,
    mode,
    start,
    queue,
    jump,
    tab,
    section,
    blind,
    autoplay,
    wrap,
    prep,
    repeat,
  };
}

export function useDeepLink() {
  return { parseDeepLinkParams };
}
