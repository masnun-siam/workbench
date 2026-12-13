// @ui-tokens
import { useRef, useState, type FormEvent } from "react";
import { Eye, EyeOff, KeyRound, Loader2 } from "lucide-react";
import { setStoredToken, verifyToken } from "../api";
import { IconButton } from "./ui/IconButton";

/**
 * Shown when `/api/health` answers 401 (FR-13, FR-18): a labelled token field with
 * show/hide, password-manager hints, and an inline error that keeps what was typed.
 */
export function UnlockScreen({ onUnlocked }: { onUnlocked: () => void }) {
  const [value, setValue] = useState("");
  const [shown, setShown] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!value.trim() || busy) return;
    setBusy(true);
    setError(null);
    const result = await verifyToken(value);
    setBusy(false);
    if (result === "ok") {
      setStoredToken(value);
      onUnlocked();
      return;
    }
    setError(
      result === "rejected" ? "Token rejected" : "Cannot reach Workbench. Check the daemon is running.",
    );
    inputRef.current?.focus();
  };

  return (
    <div className="flex min-h-dvh items-center justify-center bg-surface p-4 pt-safe pb-safe text-fg sm:p-6">
      <form
        onSubmit={submit}
        className="w-full max-w-sm space-y-4 rounded-2xl border border-line bg-raised p-6 shadow-2xl"
      >
        <div className="flex items-center gap-2.5">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-accent text-surface">
            <KeyRound className="h-4 w-4" aria-hidden />
          </div>
          <h1 className="text-body font-semibold">Unlock Workbench</h1>
        </div>
        {/* Password managers pair a credential with a username field. */}
        <input
          type="text"
          name="username"
          value="workbench"
          readOnly
          autoComplete="username"
          aria-hidden
          tabIndex={-1}
          className="visually-hidden"
        />
        <div className="space-y-1">
          <label htmlFor="unlock-token" className="block text-caption font-medium text-fg">
            Bearer token
          </label>
          <div className="relative">
            <input
              ref={inputRef}
              id="unlock-token"
              name="password"
              type={shown ? "text" : "password"}
              value={value}
              onChange={(e) => setValue(e.target.value)}
              autoComplete="current-password"
              autoCapitalize="off"
              spellCheck={false}
              placeholder="wb_…"
              aria-invalid={error ? true : undefined}
              aria-describedby={`unlock-token-help${error ? " unlock-token-error" : ""}`}
              className="w-full rounded-lg border border-line bg-surface py-2.5 pl-3 pr-12 font-mono text-caption text-fg placeholder-fg-muted focus:border-accent"
            />
            <IconButton
              label={shown ? "Hide token" : "Show token"}
              onClick={() => setShown((s) => !s)}
              aria-pressed={shown}
              className="absolute right-1 top-1/2 -translate-y-1/2"
            >
              {shown ? <EyeOff className="h-4 w-4" aria-hidden /> : <Eye className="h-4 w-4" aria-hidden />}
            </IconButton>
          </div>
          {error && (
            <p id="unlock-token-error" role="alert" className="text-caption text-danger">
              {error}
            </p>
          )}
          <p id="unlock-token-help" className="text-caption text-fg-muted">
            Run <code className="font-mono">make url</code> on the machine running Workbench, or open Connect
            Android there, to see the token.
          </p>
        </div>
        <button
          type="submit"
          disabled={!value.trim() || busy}
          className="flex w-full min-h-11 items-center justify-center gap-2 rounded-lg bg-accent py-2 text-caption font-semibold text-surface hover:bg-accent/90 disabled:opacity-50 md:min-h-9"
        >
          {busy && <Loader2 className="h-4 w-4 animate-spin" aria-hidden />}
          Unlock
        </button>
      </form>
    </div>
  );
}
