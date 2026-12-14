import { useStudyWhisper } from "@/context/StudyWhisperContext";
import { NotesHomeView } from "./NotesHomeView";
import { NoteWorkspaceView } from "./NoteWorkspaceView";

export function PrepareView() {
  const { openedNoteId } = useStudyWhisper();

  if (openedNoteId === null) {
    return <NotesHomeView />;
  }

  return <NoteWorkspaceView />;
}
