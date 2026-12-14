import { BookOpen, Smartphone, SlidersHorizontal } from "lucide-react";
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "@/components/ui/accordion";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";

export function SetupGuidesAccordion() {
  return (
    <Card className="apple-card border-border">
      <CardHeader className="pb-2">
        <CardTitle className="flex items-center gap-2 text-base font-semibold tracking-tight">
          <BookOpen className="h-4 w-4 text-primary" />
          iPhone 17 Quick Setup Guides
        </CardTitle>
        <CardDescription className="text-xs leading-relaxed">
          Install StudyWhisper as a full-screen Home Screen app and map hands-free hardware
          controls.
        </CardDescription>
      </CardHeader>

      <CardContent className="pt-1">
        <Accordion type="multiple" className="w-full">
          <AccordionItem value="pwa-install">
            <AccordionTrigger className="py-3.5 text-sm font-medium hover:no-underline">
              <span className="flex items-center gap-2.5 text-left">
                <Smartphone className="h-4 w-4 shrink-0 text-primary" />
                Add StudyWhisper to iPhone 17 Home Screen (PWA)
              </span>
            </AccordionTrigger>
            <AccordionContent className="pb-4">
              <ol className="list-decimal space-y-2 pl-5 text-xs leading-relaxed text-muted-foreground">
                <li>
                  Open the active server URL above in{" "}
                  <span className="font-semibold text-foreground">Safari</span> on your iPhone 17.
                </li>
                <li>
                  Tap the <span className="font-semibold text-foreground">Share</span> button
                  (square with up arrow) at the bottom of Safari.
                </li>
                <li>
                  Scroll down and tap{" "}
                  <span className="font-semibold text-foreground">Add to Home Screen</span> →{" "}
                  <span className="font-semibold text-foreground">Add</span>. Launches full-screen
                  with Dynamic Island safe-area padding, Lock Screen media controls, and AirPods
                  tap support.
                </li>
              </ol>
            </AccordionContent>
          </AccordionItem>

          <AccordionItem value="action-button">
            <AccordionTrigger className="py-3.5 text-sm font-medium hover:no-underline">
              <span className="flex items-center gap-2.5 text-left">
                <SlidersHorizontal className="h-4 w-4 shrink-0 text-primary" />
                Map Play/Pause &amp; Quick Jump to Action Button &amp; Back Tap
              </span>
            </AccordionTrigger>
            <AccordionContent className="pb-4">
              <ol className="list-decimal space-y-2 pl-5 text-xs leading-relaxed text-muted-foreground">
                <li>
                  Create the{" "}
                  <span className="font-semibold text-foreground">
                    Action Button Play/Pause Toggle
                  </span>{" "}
                  or <span className="font-semibold text-foreground">Quick Jump to Q#</span>{" "}
                  shortcut from the recipes above.
                </li>
                <li>
                  On iPhone 17, open{" "}
                  <span className="font-semibold text-foreground">
                    Settings → Action Button → Shortcut
                  </span>{" "}
                  and assign your StudyWhisper shortcut for 1-press hands-free pause and resume.
                </li>
                <li>
                  Bonus: Open{" "}
                  <span className="font-semibold text-foreground">
                    Settings → Accessibility → Touch → Back Tap → Double Tap
                  </span>{" "}
                  and link <span className="font-semibold text-foreground">Repeat Chunk</span> so
                  tapping the back of your phone replays the last 4–5 words while writing.
                </li>
              </ol>
            </AccordionContent>
          </AccordionItem>
        </Accordion>
      </CardContent>
    </Card>
  );
}
