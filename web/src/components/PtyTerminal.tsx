import { useEffect, useState, type ComponentType } from "react";

type Impl = ComponentType<{ sessionId: string }>;

// xterm and its fit addon (~290 KB) load on the first terminal mount, not with the app (G-35).
let implPromise: Promise<Impl> | null = null;
function loadImpl(): Promise<Impl> {
  implPromise ??= import("./PtyTerminalImpl").then(
    (m) => m.default,
    (err: unknown) => {
      implPromise = null; // let Retry try again
      throw err;
    },
  );
  return implPromise;
}

const frame = "h-full w-full rounded-lg border border-zinc-800 bg-zinc-950";

/** Same export and props as before; MiniDock, RunDetailView and RunsPage need no change. */
export function PtyTerminal({ sessionId }: { sessionId: string }) {
  const [impl, setImpl] = useState<{ C: Impl } | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    loadImpl().then(
      (C) => !cancelled && setImpl({ C }),
      (err: unknown) => !cancelled && setFailed(err instanceof Error ? err.message : String(err)),
    );
    return () => {
      cancelled = true;
    };
  }, [attempt]);

  if (impl) return <impl.C sessionId={sessionId} />;
  if (failed) {
    return (
      <div role="alert" className={`${frame} flex flex-col items-center justify-center gap-2 p-4 text-center`}>
        <p className="text-sm text-zinc-200">The terminal could not load.</p>
        <p className="break-words text-xs text-zinc-400">{failed}</p>
        <button
          type="button"
          onClick={() => {
            setFailed(null);
            setAttempt((n) => n + 1);
          }}
          className="min-h-10 rounded-lg border border-zinc-700 px-3 text-sm text-zinc-100 hover:bg-zinc-800"
        >
          Retry
        </button>
      </div>
    );
  }
  return (
    <div className={`${frame} flex items-center justify-center`}>
      <span role="status" className="text-xs text-zinc-400">
        Loading terminal…
      </span>
    </div>
  );
}
