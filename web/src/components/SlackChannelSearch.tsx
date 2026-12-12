import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Hash, Loader2, Lock, Search } from "lucide-react";
import { api } from "../api";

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

  const results = debounced
    ? search.data ?? []
    : (directory.data?.items ?? []).filter((i) => i.kind === "channel" && !(i.extra ?? "").includes("not a member")).slice(0, 12);

  return (
    <div className="space-y-1.5">
      <div className="relative">
        <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-500" />
        <input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder={placeholder}
          className="w-full rounded-lg border border-zinc-800 bg-zinc-950 py-2 pl-8 pr-8 text-xs text-zinc-100 placeholder-zinc-600 outline-none focus:border-indigo-500"
        />
        {search.isFetching && (
          <Loader2 className="absolute right-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 animate-spin text-zinc-500" />
        )}
      </div>
      {search.error && debounced && (
        <div className="text-[11px] text-rose-400">{(search.error as Error).message}</div>
      )}
      <div className="flex flex-wrap gap-1.5">
        {results.map((r) => (
          <button
            key={r.id}
            type="button"
            onClick={() => onSelect(r.id, r.label)}
            className={`inline-flex min-h-9 items-center gap-1 rounded-md border px-2 text-[11px] md:min-h-0 md:py-0.5 ${
              selectedId === r.id
                ? "border-indigo-500/60 bg-indigo-500/15 text-indigo-200"
                : "border-zinc-800 text-zinc-300 hover:border-zinc-700 hover:bg-zinc-800"
            }`}
          >
            {(r.extra ?? "").startsWith("private") ? <Lock className="h-3 w-3" /> : <Hash className="h-3 w-3" />}
            {r.label.replace(/^#/, "")}
          </button>
        ))}
        {debounced && !search.isFetching && results.length === 0 && !search.error && (
          <span className="text-[11px] text-zinc-500">No channels match “{debounced}”.</span>
        )}
      </div>
    </div>
  );
}
