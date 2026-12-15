// @ui-tokens
import { useEffect, useRef, useState } from "react";
import { Plus, RotateCcw } from "lucide-react";
import { Callout, SettingsCard, secondaryBtn } from "./SettingsParts";
import { Kbd, ShortcutKeys } from "../ui/Kbd";
import { IconButton } from "../ui/IconButton";
import {
  eventToBinding,
  findConflicts,
  getOverrides,
  keysFor,
  resetAllBindings,
  resetBinding,
  setBinding,
  setShortcutsPaused,
  shortcutGroups,
  useShortcutsVersion,
  type ShortcutDef,
} from "../../lib/shortcuts";

/** How long the recorder waits for the second key of a chord ("g" then "r"). */
const CHORD_WAIT_MS = 900;

interface Recording {
  id: string;
  mode: "replace" | "add";
}

/**
 * Records the next key press (or two plain keys in a row, as a chord) while active.
 * Shortcuts are paused meanwhile so the key being recorded doesn't also fire.
 */
function useRecorder(active: boolean, onDone: (binding: string | null) => void) {
  const done = useRef(onDone);
  done.current = onDone;
  useEffect(() => {
    if (!active) return;
    setShortcutsPaused(true);
    let first: string | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const commit = (b: string | null) => {
      clearTimeout(timer);
      done.current(b);
    };
    const onKey = (e: KeyboardEvent) => {
      const b = eventToBinding(e);
      if (!b) return;
      e.preventDefault();
      e.stopPropagation();
      if (!first && b === "escape") return commit(null);
      const plain = !b.includes("+") || b === "+";
      if (first) return commit(plain ? `${first} ${b}` : first);
      if (!plain) return commit(b);
      first = b;
      timer = setTimeout(() => commit(first), CHORD_WAIT_MS);
    };
    window.addEventListener("keydown", onKey, true);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("keydown", onKey, true);
      setShortcutsPaused(false);
    };
  }, [active]);
}

function Row({ def, recording, onRecord }: { def: ShortcutDef; recording: Recording | null; onRecord: (r: Recording) => void }) {
  const overridden = !!getOverrides()[def.id];
  const conflicts = keysFor(def.id).flatMap((k) => findConflicts(def.id, k));
  const isRecording = recording?.id === def.id;
  return (
    <div className="py-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0 text-body text-fg">
          {def.description}
          {overridden && <span className="ml-2 text-caption text-accent">changed</span>}
        </div>
        <div className="flex items-center gap-1.5">
          {isRecording ? (
            <span role="status" className="text-caption text-accent">
              Press keys… <Kbd binding="escape" /> cancels
            </span>
          ) : (
            <ShortcutKeys id={def.id} />
          )}
          {def.fixed ? (
            <span className="text-caption text-fg-muted">fixed</span>
          ) : (
            <>
              <button type="button" className={secondaryBtn} disabled={!!recording} onClick={() => onRecord({ id: def.id, mode: "replace" })}>
                Change
              </button>
              <IconButton label={`Add another key for ${def.description}`} disabled={!!recording} onClick={() => onRecord({ id: def.id, mode: "add" })}>
                <Plus className="h-4 w-4" aria-hidden />
              </IconButton>
              <IconButton label={`Reset ${def.description}`} disabled={!overridden || !!recording} onClick={() => resetBinding(def.id)}>
                <RotateCcw className="h-4 w-4" aria-hidden />
              </IconButton>
            </>
          )}
        </div>
      </div>
      {conflicts.length > 0 && (
        <div className="mt-1.5">
          <Callout>Also used by: {[...new Set(conflicts.map((c) => `${c.description} (${c.group})`))].join(", ")}. Only one will fire.</Callout>
        </div>
      )}
    </div>
  );
}

/** Settings → Keyboard: every shortcut in the registry, rebindable, saved in this browser. */
export function KeyboardSettings() {
  useShortcutsVersion();
  const [recording, setRecording] = useState<Recording | null>(null);
  useRecorder(!!recording, (binding) => {
    const r = recording;
    setRecording(null);
    if (!r || !binding) return;
    const current = keysFor(r.id);
    setBinding(r.id, r.mode === "add" ? [...current.filter((k) => k !== binding), binding] : [binding]);
  });
  const anyChanged = Object.keys(getOverrides()).length > 0;

  return (
    <>
      <SettingsCard
        title="Keyboard shortcuts"
        description={
          <>
            Saved in this browser and applied at once. Two plain keys pressed quickly (like <Kbd binding="g r" />) record as a chord. Press{" "}
            <Kbd binding="?" /> anywhere to see them all.
          </>
        }
        actions={
          <button type="button" className={secondaryBtn} disabled={!anyChanged || !!recording} onClick={resetAllBindings}>
            <RotateCcw className="h-3.5 w-3.5" aria-hidden />
            Reset all
          </button>
        }
      >
        <div className="space-y-5">
          {shortcutGroups().map((g) => (
            <section key={g.group} aria-label={g.group}>
              <h4 className="text-caption font-semibold uppercase tracking-wide text-fg-muted">{g.group}</h4>
              <div className="divide-y divide-line">
                {g.items.map((d) => (
                  <Row key={d.id} def={d} recording={recording} onRecord={setRecording} />
                ))}
              </div>
            </section>
          ))}
        </div>
      </SettingsCard>
    </>
  );
}
