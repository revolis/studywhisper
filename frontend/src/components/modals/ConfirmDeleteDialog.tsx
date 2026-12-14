import { useState } from "react";
import { Loader2, Trash2 } from "lucide-react";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { useStudyWhisper } from "@/context/StudyWhisperContext";

export function ConfirmDeleteDialog() {
  const { confirmDeleteTarget, closeConfirmDelete, executeConfirmDelete } = useStudyWhisper();
  const [deleting, setDeleting] = useState(false);

  const isOpen = Boolean(confirmDeleteTarget);
  const isPack = confirmDeleteTarget?.kind === "pack";

  const handleConfirm = async (e: React.MouseEvent<HTMLButtonElement>) => {
    e.preventDefault();
    setDeleting(true);
    try {
      await executeConfirmDelete();
    } finally {
      setDeleting(false);
    }
  };

  return (
    <AlertDialog
      open={isOpen}
      onOpenChange={(open) => {
        if (!open && !deleting) closeConfirmDelete();
      }}
    >
      <AlertDialogContent
        overlayClassName="z-[60]"
        className="z-[60] rounded-2xl border-border sm:max-w-md"
      >
        <AlertDialogHeader>
          <AlertDialogTitle className="flex items-center gap-2 text-base font-semibold tracking-tight">
            <Trash2 className="h-4 w-4 text-destructive" />
            {isPack ? "Remove Offline School Pack?" : "Delete Saved Note?"}
          </AlertDialogTitle>
          <AlertDialogDescription className="text-xs leading-relaxed">
            {isPack ? (
              <>
                Remove{" "}
                <span className="font-semibold text-foreground">
                  {confirmDeleteTarget?.title}
                </span>{" "}
                from this device&apos;s offline storage? Cached audio clips still shared by other
                offline packs will be preserved.
              </>
            ) : (
              <>
                Permanently delete{" "}
                <span className="font-semibold text-foreground">
                  {confirmDeleteTarget?.title}
                </span>{" "}
                from your server study library? This cannot be undone.
              </>
            )}
          </AlertDialogDescription>
        </AlertDialogHeader>

        <AlertDialogFooter>
          <AlertDialogCancel disabled={deleting} className="rounded-xl">
            Cancel
          </AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            disabled={deleting}
            onClick={(e) => void handleConfirm(e)}
            className="gap-1.5 rounded-xl"
          >
            {deleting ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Trash2 className="h-3.5 w-3.5" />
            )}
            {isPack ? "Remove Pack" : "Delete Note"}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
