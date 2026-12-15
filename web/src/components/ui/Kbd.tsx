// @ui-tokens
import { formatBinding } from "../../lib/shortcuts/keys";
import { useKeysFor } from "../../lib/shortcuts/overrides";

/** One key hint. `binding` is a registry key string ("mod+k", "g r"); `children` is literal text. */
export function Kbd({ binding, children, className = "" }: { binding?: string; children?: React.ReactNode; className?: string }) {
  return (
    <kbd className={`rounded border border-line bg-surface px-1.5 py-0.5 font-mono text-hint text-fg-muted ${className}`}>
      {binding ? formatBinding(binding) : children}
    </kbd>
  );
}

/** The live (possibly rebound) first key of a registry shortcut, or nothing when unbound. */
export function ShortcutKbd({ id, className }: { id: string; className?: string }) {
  const keys = useKeysFor(id);
  if (keys.length === 0) return null;
  return <Kbd binding={keys[0]} className={className} />;
}

/** Every live key of a registry shortcut, or "unbound". */
export function ShortcutKeys({ id }: { id: string }) {
  const keys = useKeysFor(id);
  if (keys.length === 0) return <span className="text-caption text-fg-muted">unbound</span>;
  return (
    <span className="flex flex-wrap items-center justify-end gap-1">
      {keys.map((k) => (
        <Kbd key={k} binding={k} />
      ))}
    </span>
  );
}
