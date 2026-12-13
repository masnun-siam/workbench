import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { ConfirmDialog, type ConfirmOptions } from "../components/ui/ConfirmDialog";

export type { ConfirmOptions };

type Confirm = (opts: ConfirmOptions) => Promise<boolean>;

const ConfirmContext = createContext<Confirm | null>(null);

/** `confirm(opts)` opens the in-app confirmation (FR-8, replaces window.confirm). */
export function useConfirm(): Confirm {
  const confirm = useContext(ConfirmContext);
  if (!confirm) throw new Error("useConfirm must be used inside <ConfirmProvider>");
  return confirm;
}

interface Pending {
  id: number;
  options: ConfirmOptions;
  resolve: (ok: boolean) => void;
}

/** Holds a queue: a second confirm() waits until the first one closes. */
export function ConfirmProvider({ children }: { children: ReactNode }) {
  const [queue, setQueue] = useState<Pending[]>([]);
  const queueRef = useRef<Pending[]>([]);
  queueRef.current = queue;
  const nextId = useRef(1);

  const confirm = useCallback<Confirm>(
    (options) => new Promise<boolean>((resolve) => setQueue((q) => [...q, { id: nextId.current++, options, resolve }])),
    [],
  );

  // Unmounting while a confirmation is open (or queued) answers "no".
  useEffect(() => () => queueRef.current.forEach((p) => p.resolve(false)), []);

  const current = queue[0];
  // Answers one confirmation once: a second Cancel in the same tick must not drop the next one.
  const answeredId = useRef<number | null>(null);
  const done = (ok: boolean) => {
    if (answeredId.current === current.id) return;
    answeredId.current = current.id;
    const { id, resolve } = current;
    setQueue((q) => q.filter((p) => p.id !== id));
    resolve(ok);
  };

  return (
    <ConfirmContext.Provider value={confirm}>
      {children}
      {current && <ConfirmDialog key={current.id} options={current.options} onDone={done} />}
    </ConfirmContext.Provider>
  );
}
