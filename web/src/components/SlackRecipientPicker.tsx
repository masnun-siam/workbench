// @ui-tokens
import { useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertCircle, Hash, RefreshCw, User } from "lucide-react";
import { api } from "../api";
import SearchableSelect, { type SearchableOption } from "./SearchableSelect";
import { Field } from "./ui/Field";
import { IconButton } from "./ui/IconButton";
import { SegmentedControl } from "./ui/SegmentedControl";
import { Time } from "./ui/Time";

type Kind = "all" | "channel" | "person";

interface Props {
  recipientId: string;
  recipientLabel: string;
  onChange: (id: string, label: string) => void;
}

const KINDS: { value: Kind; label: string }[] = [
  { value: "all", label: "All" },
  { value: "channel", label: "Channels" },
  { value: "person", label: "People" },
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

  // User groups (@handle) are directory entries for rendering mentions, not recipients.
  const items = useMemo(() => (data?.items ?? []).filter((i) => i.kind !== "group"), [data]);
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
  const updated = data?.updated_at ?? null;

  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2">
        <SegmentedControl
          label="Recipient type"
          options={KINDS}
          value={kind}
          onChange={(v) => setKind(v as Kind)}
          className="shrink-0"
        />
        <label className="min-w-0 flex-1">
          <span className="visually-hidden">Recipient</span>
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
        </label>
        <IconButton
          label="Refresh Slack directory"
          onClick={refresh}
          disabled={refreshing || data?.refreshing}
          className="border border-line bg-surface"
        >
          <RefreshCw aria-hidden className={`h-3.5 w-3.5 ${refreshing || data?.refreshing ? "animate-spin" : ""}`} />
        </IconButton>
      </div>

      {(loadError || refreshError) && (
        <div className="flex items-start gap-1.5 text-caption text-danger">
          <AlertCircle aria-hidden className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span className="break-words">{refreshError || loadError}</span>
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2 text-caption text-fg-muted">
        <span className="inline-flex items-center gap-1">
          {data && (
            <>
              <Hash aria-hidden className="h-3 w-3" />
              {items.filter((i) => i.kind === "channel").length}
              <User aria-hidden className="ml-1.5 h-3 w-3" />
              {items.filter((i) => i.kind === "person").length}
              {updated && (
                <span className="ml-1.5">
                  · cached <Time value={updated} />
                </span>
              )}
            </>
          )}
        </span>
        <button
          type="button"
          onClick={() => setManual((m) => !m)}
          className="hit-target rounded-md px-2 text-accent hover:bg-accent/10"
        >
          {manual ? "Hide manual ID" : "Enter ID manually"}
        </button>
      </div>

      {manual && (
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          <Field label="Slack ID">
            <input
              value={recipientId}
              onChange={(e) => onChange(e.target.value, byId.get(e.target.value.trim())?.label ?? recipientLabel)}
              placeholder="C… / U… / D…"
              className="hit-target w-full rounded-lg border border-line bg-surface px-3 font-mono text-caption text-fg outline-none placeholder:text-fg-muted focus:border-accent"
            />
          </Field>
          <Field label="Label">
            <input
              value={recipientLabel}
              onChange={(e) => onChange(recipientId, e.target.value)}
              placeholder="#general"
              className="hit-target w-full rounded-lg border border-line bg-surface px-3 text-caption text-fg outline-none placeholder:text-fg-muted focus:border-accent"
            />
          </Field>
        </div>
      )}
    </div>
  );
}
