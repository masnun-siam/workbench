import { useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertCircle, Hash, RefreshCw, User } from "lucide-react";
import { api } from "../api";
import SearchableSelect, { type SearchableOption } from "./SearchableSelect";

type Kind = "all" | "channel" | "person";

interface Props {
  recipientId: string;
  recipientLabel: string;
  onChange: (id: string, label: string) => void;
}

const KINDS: { id: Kind; label: string }[] = [
  { id: "all", label: "All" },
  { id: "channel", label: "Channels" },
  { id: "person", label: "People" },
];

/** Pick a Slack channel or person from the cached directory, or type an ID by hand. */
export function SlackRecipientPicker({ recipientId, recipientLabel, onChange }: Props) {
  const qc = useQueryClient();
  const [kind, setKind] = useState<Kind>("all");
  const [manual, setManual] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [refreshError, setRefreshError] = useState("");

  const { data, isLoading, error } = useQuery({
    queryKey: ["slack-directory"],
    queryFn: api.slackDirectory,
    staleTime: 10 * 60_000,
    retry: false,
    // While the server refreshes in the background, poll until fresh data lands.
    refetchInterval: (q) => (q.state.data?.refreshing ? 5000 : false),
  });

  const items = data?.items ?? [];
  const byId = useMemo(() => new Map(items.map((i) => [i.id, i])), [items]);

  // A saved ID not in the directory (e.g. a DM) is easier to edit by hand.
  useEffect(() => {
    if (data && recipientId && !byId.has(recipientId)) setManual(true);
  }, [data, recipientId, byId]);

  const options: SearchableOption[] = useMemo(
    () =>
      items
        .filter((i) => kind === "all" || i.kind === kind)
        .map((i) => ({
          value: i.id,
          label: i.label,
          hint: [kind === "all" ? (i.kind === "channel" ? "channel" : "person") : null, i.extra, i.id]
            .filter(Boolean)
            .join(" · "),
        })),
    [items, kind]
  );

  const refresh = async () => {
    setRefreshing(true);
    setRefreshError("");
    try {
      qc.setQueryData(["slack-directory"], await api.refreshSlackDirectory());
    } catch (e) {
      setRefreshError(e instanceof Error ? e.message : "Refresh failed");
    } finally {
      setRefreshing(false);
    }
  };

  const loadError = error instanceof Error ? error.message : "";
  const updated = data?.updated_at ? new Date(data.updated_at).toLocaleString() : null;

  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2">
        <div className="flex shrink-0 rounded-lg border border-zinc-800 bg-zinc-950 p-0.5">
          {KINDS.map((k) => (
            <button
              key={k.id}
              type="button"
              onClick={() => setKind(k.id)}
              aria-pressed={kind === k.id}
              className={`min-h-9 rounded-md px-2 text-[11px] md:min-h-0 md:py-1 ${
                kind === k.id ? "bg-zinc-800 text-zinc-100" : "text-zinc-400 hover:text-zinc-200"
              }`}
            >
              {k.label}
            </button>
          ))}
        </div>
        <div className="min-w-0 flex-1">
          <SearchableSelect
            value={recipientId}
            onChange={(id) => {
              const it = byId.get(id);
              onChange(id, it?.label ?? id);
            }}
            options={options}
            maxResults={200}
            fallbackLabel={recipientLabel ? `${recipientLabel} (${recipientId})` : recipientId}
            placeholder={isLoading ? "Loading Slack directory…" : "Select a channel or person"}
            searchPlaceholder="Filter by name, title or ID…"
            className="w-full"
          />
        </div>
        <button
          type="button"
          onClick={refresh}
          disabled={refreshing || data?.refreshing}
          title={updated ? `Refresh from Slack (cached ${updated})` : "Refresh from Slack"}
          aria-label="Refresh Slack directory"
          className="inline-flex min-h-10 shrink-0 items-center rounded-lg border border-zinc-800 bg-zinc-950 px-2.5 text-zinc-400 hover:text-zinc-200 disabled:opacity-50 md:min-h-0 md:py-1.5"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${refreshing || data?.refreshing ? "animate-spin" : ""}`} />
        </button>
      </div>

      {(loadError || refreshError) && (
        <div className="flex items-start gap-1.5 text-xs text-rose-400">
          <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span className="break-words">{refreshError || loadError}</span>
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-zinc-500">
        <span className="inline-flex items-center gap-1">
          {data && (
            <>
              <Hash className="h-3 w-3" />
              {items.filter((i) => i.kind === "channel").length}
              <User className="ml-1.5 h-3 w-3" />
              {items.filter((i) => i.kind === "person").length}
              {updated && <span className="ml-1.5">· cached {updated}</span>}
            </>
          )}
        </span>
        <button
          type="button"
          onClick={() => setManual((m) => !m)}
          className="min-h-9 text-indigo-400 hover:text-indigo-300 md:min-h-0"
        >
          {manual ? "Hide manual ID" : "Enter ID manually"}
        </button>
      </div>

      {manual && (
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          <input
            value={recipientId}
            onChange={(e) => onChange(e.target.value, byId.get(e.target.value.trim())?.label ?? recipientLabel)}
            placeholder="Slack ID (C… / U… / D…)"
            className="min-h-10 w-full rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-1.5 font-mono text-xs text-zinc-100 placeholder-zinc-600 outline-none focus:border-indigo-500 md:min-h-0"
          />
          <input
            value={recipientLabel}
            onChange={(e) => onChange(recipientId, e.target.value)}
            placeholder="Label (#general)"
            className="min-h-10 w-full rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-1.5 text-xs text-zinc-100 placeholder-zinc-600 outline-none focus:border-indigo-500 md:min-h-0"
          />
        </div>
      )}
    </div>
  );
}
