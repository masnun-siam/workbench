import type { QuickNote, QuickNotesMeta } from "../../src/types";
import { FIXED_TIME } from "./shell";

/** Quick Notes tab and the Home quick-notes card. */

export const quickNotes: QuickNote[] = [
  {
    id: "qn-1",
    title: "Webhook retry idea",
    body: "Back off exponentially, cap at 1 h.",
    tags: ["idea"],
    manual_tags: ["idea"],
    color: "indigo",
    pinned: true,
    archived: false,
    trashed_at: null,
    context: null,
    promotions: [],
    created_at: FIXED_TIME,
    updated_at: FIXED_TIME,
  },
];

export const quickNotesMeta: QuickNotesMeta = {
  counts: { all: 1, pinned: 1, archived: 0, trash: 0 },
  tags: [{ tag: "idea", count: 1 }],
};

export const quickNotesFixtures = {
  "GET /api/quick-notes": quickNotes,
  "GET /api/quick-notes/meta": quickNotesMeta,
};
