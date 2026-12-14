import { useEffect } from "react";
import { ConnectionCard } from "@/components/ios/ConnectionCard";
import { RecipesGridCard } from "@/components/ios/RecipesGridCard";
import { SetupGuidesAccordion } from "@/components/ios/SetupGuidesAccordion";
import { ShortcutBuilderCard } from "@/components/ios/ShortcutBuilderCard";
import { useStudyWhisper } from "@/context/StudyWhisperContext";

export function IosShortcutsSettingsSection() {
  const { isOnline, refreshIosHub } = useStudyWhisper();

  useEffect(() => {
    if (isOnline) {
      void refreshIosHub();
    }
  }, [isOnline, refreshIosHub]);

  return (
    <div className="space-y-5">
      <div className="grid grid-cols-1 gap-5 xl:grid-cols-2">
        <ConnectionCard />
        <ShortcutBuilderCard />
      </div>
      <RecipesGridCard />
      <SetupGuidesAccordion />
    </div>
  );
}
