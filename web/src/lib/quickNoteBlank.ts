// @ui-tokens
import type { QuickNote } from "../types";

/** The title `handleCreateBlank` gives a new note (epic #1 Decisions D3). */
export const BLANK_TITLE = "Untitled note";

/**
 * FR-20: a note that was never edited (updated_at still equals created_at), has an
 * empty body, still has the default or an empty title, and is not in the Trash.
 */
export function isBlankNeverEdited(
  note: Pick<QuickNote, "created_at" | "updated_at" | "title" | "body" | "trashed_at">,
): boolean {
  return (
    note.updated_at === note.created_at &&
    note.body.trim() === "" &&
    (note.title === "" || note.title === BLANK_TITLE) &&
    !note.trashed_at
  );
}
