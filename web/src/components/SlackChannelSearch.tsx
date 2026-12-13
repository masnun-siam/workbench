// @ui-tokens
import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Hash, Loader2, Lock, Search } from "lucide-react";
import { api } from "../api";
import { ListSkeleton } from "./ui/Skeleton";
import { ErrorState, NoResults } from "./ui/ListState";

interface Props {
  onSelect: (id: string, label: string) => void;
  selectedId?: string;
  placeholder?: string;
}

/** Live Slack channel search (`slackcli search channels`, i.e. slack_read mode=search kind=channels).
 * Empty query shows the channels you are a member of from the cached directory. */
export function SlackChannelSearch({ onSelect, selectedId, placeholder = "Search channels…" }: Props) {
  const [q, setQ] = useState("");
  const [debounced, setDebounced] = useState("");
  const [showAll, setShowAll] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setDebounced(q.trim()), 300);
    return () => clearTimeout(t);
  }, [q]);

  const search = useQuery({
    queryKey: ["slack-search", "channels", debounced],
    queryFn: () => api.searchSlack("channels", debounced),
    enabled: debounced.length > 0,
    staleTime: 60_000,
    retry: false,
  });
  const directory = useQuery({ queryKey: ["slack-directory"], queryFn: api.slackDirectory, staleTime: 5 * 60_000 });

  const DEFAULT_ROW = 12;
  const joined = (directory.data?.items ?? []).filter(
    (i) => i.kind === "channel" && !(i.extra ?? "").includes("not a member"),
  );
  const results = debounced ? search.data ?? [] : showAll ? joined : joined.slice(0, DEFAULT_ROW);
  const clear = () => {
    setQ("");
    setDebounced("");
  };
  const failed = Boolean(debounced && search.error);
  const noMatch = Boolean(debounced && !search.isFetching && !failed && results.length === 0);

  return (
    <div className="space-y-1.5">
      <div className="relative">
        <Search aria-hidden className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-fg-muted" />
        <input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder={placeholder}
          aria-label="Search channels" className="hit-target w-full rounded-lg border border-line bg-surface pl-8 pr-8 text-caption text-fg placeholder:text-fg-muted outline-none focus:border-accent"
        />
        {search.isFetching && (
          <Loader2 aria-hidden className="absolute right-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 animate-spin text-fg-muted" />
        )}
      </div>
      {failed && (
        <ErrorState
          message="Couldn't search Slack channels. Check that Slack is connected, then try again."
          onRetry={() => search.refetch()}
        />
      )}
      {(debounced ? search.isFetching && !search.data : directory.isLoading) && (
        <ListSkeleton rows={2} label="Loading channels…" />
      )}
      <div className="flex flex-wrap gap-1.5">
        {results.map((r) => (
          <button
            key={r.id}
            type="button"
            onClick={() => onSelect(r.id, r.label)}
            className={`hit-target inline-flex items-center gap-1 rounded-md border px-2 text-caption ${
              selectedId === r.id
                ? "border-accent/60 bg-accent/15 text-accent"
                : "border-line text-fg hover:border-line hover:bg-line"
            }`}
          >
            {(r.extra ?? "").startsWith("private") ? <Lock aria-hidden className="h-3 w-3" /> : <Hash aria-hidden className="h-3 w-3" />}
            {r.label.replace(/^#/, "")}
          </button>
        ))}
      </div>
      {noMatch && <NoResults query={debounced} onClear={clear} />}
      {!debounced && joined.length > DEFAULT_ROW && (
        <div className="flex items-center gap-2 text-caption text-fg-muted">
          <span>{showAll ? `Showing all ${joined.length}` : `Showing ${DEFAULT_ROW} of ${joined.length}`}</span>
          <button
            type="button"
            onClick={() => setShowAll((v) => !v)}
            className="hit-target rounded-md px-2 text-accent hover:bg-accent/10"
          >
            {showAll ? "Show fewer" : "Show all"}
          </button>
        </div>
      )}
    </div>
  );
}
