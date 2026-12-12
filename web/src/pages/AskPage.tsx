import { useState } from "react";
import Select from "../components/Select";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, Loader2, MessageSquarePlus, Trash2 } from "lucide-react";
import { api } from "../api";
import type { FrontdoorEngine, FrontdoorModel, RunRecord } from "../types";
import { FrontdoorChat } from "../components/FrontdoorChat";
import { EngineToggle, ModelToggle } from "../components/FrontdoorModel";

interface Props {
  engine: FrontdoorEngine;
  onEngine: (e: FrontdoorEngine) => void;
  model: FrontdoorModel;
  onModel: (m: FrontdoorModel) => void;
  getContext: () => Record<string, unknown>;
  onLink: (href: string) => boolean;
  onOpenSettings?: () => void;
  isActive: boolean;
  /** Chat to open (set from the drawer's "open in Ask"). */
  openChatId: string | null;
}

type AskTab = "history" | "activity";

function fmt(ts: string) {
  const d = new Date(ts);
  return Number.isNaN(d.getTime()) ? ts : d.toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

export function AskPage({ engine, onEngine, model, onModel, getContext, onLink, onOpenSettings, isActive, openChatId }: Props) {
  const [tab, setTab] = useState<AskTab>("history");
  return (
    <div className="flex h-full flex-col">
      <div className="flex shrink-0 items-center gap-1 border-b border-zinc-800 px-3 pt-2 sm:px-4">
        <h1 className="mr-3 text-sm font-semibold text-zinc-100">Ask</h1>
        {(["history", "activity"] as const).map((t) => (
          <button
            key={t}
            onClick={() => setTab(t)}
            className={`min-h-10 border-b-2 px-3 text-xs font-medium capitalize ${
              tab === t ? "border-indigo-500 text-zinc-100" : "border-transparent text-zinc-500 hover:text-zinc-300"
            }`}
          >
            {t}
          </button>
        ))}
      </div>
      <div className="min-h-0 flex-1">
        {tab === "history" ? (
          <HistoryTab engine={engine} onEngine={onEngine} model={model} onModel={onModel} getContext={getContext} onLink={onLink} onOpenSettings={onOpenSettings} isActive={isActive} openChatId={openChatId} />
        ) : (
          <ActivityTab isActive={isActive} />
        )}
      </div>
    </div>
  );
}

function HistoryTab({ engine, onEngine, model, onModel, getContext, onLink, onOpenSettings, isActive, openChatId }: Props) {
  const qc = useQueryClient();
  const [chatId, setChatId] = useState<string | null>(null);
  const [lastOpen, setLastOpen] = useState<string | null>(null);
  const [opened, setOpened] = useState(false);
  const [err, setErr] = useState("");

  // Adopt a chat handed over from the drawer.
  if (openChatId && openChatId !== lastOpen) {
    setLastOpen(openChatId);
    setChatId(openChatId);
    setOpened(true);
  }

  const { data: chats = [], isLoading, error } = useQuery({
    queryKey: ["fd-chats"],
    queryFn: () => api.frontdoorListChats(100),
    refetchInterval: isActive ? 5000 : false,
    retry: false,
  });

  const open = (id: string | null) => {
    setChatId(id);
    setOpened(true);
  };

  if (opened) {
    return (
      <div className="flex h-full flex-col">
        <div className="flex shrink-0 items-center gap-2 border-b border-zinc-800 px-3 py-2">
          <button
            onClick={() => {
              setOpened(false);
              setChatId(null);
              qc.invalidateQueries({ queryKey: ["fd-chats"] });
            }}
            className="inline-flex min-h-10 items-center gap-1 rounded-lg px-2 text-xs text-zinc-300 hover:bg-zinc-900 md:min-h-0 md:py-1.5"
          >
            <ArrowLeft className="h-3.5 w-3.5" /> History
          </button>
          <span className="min-w-0 flex-1 truncate text-xs text-zinc-500">
            {chats.find((c) => c.id === chatId)?.title ?? (chatId ? "" : "New chat")}
          </span>
          <EngineToggle
            engine={chatId ? (chats.find((c) => c.id === chatId)?.engine === "claude" ? "claude" : "hermes") : engine}
            onChange={(e) => {
              onEngine(e);
              setChatId(null);
            }}
          />
          {(chatId ? chats.find((c) => c.id === chatId)?.engine === "claude" : engine === "claude") && (
            <ModelToggle model={model} onChange={onModel} />
          )}
        </div>
        <div className="mx-auto min-h-0 w-full max-w-3xl flex-1">
          <FrontdoorChat
            chatId={chatId}
            onChatCreated={(c) => setChatId(c.id)}
            getContext={getContext}
            onLink={onLink}
            engine={engine}
            model={model}
            onOpenSettings={onOpenSettings}
            onSwitchEngine={(e) => {
              onEngine(e);
              setChatId(null);
            }}
            autoFocus
          />
        </div>
      </div>
    );
  }

  return (
    <div className="mx-auto h-full max-w-3xl overflow-y-auto p-3 sm:p-4">
      <div className="mb-3 flex items-center justify-between">
        <p className="text-xs text-zinc-500">Front-door conversations</p>
        <button
          onClick={() => open(null)}
          className="inline-flex min-h-10 items-center gap-1.5 rounded-lg bg-indigo-600 px-3 text-xs font-semibold text-white hover:bg-indigo-500 md:min-h-0 md:py-2"
        >
          <MessageSquarePlus className="h-3.5 w-3.5" /> New chat
        </button>
      </div>
      {err && <div className="mb-2 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">{err}</div>}
      {isLoading ? (
        <div className="flex items-center gap-2 p-4 text-xs text-zinc-500">
          <Loader2 className="h-3.5 w-3.5 animate-spin" /> Loading…
        </div>
      ) : error ? (
        <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
          {error instanceof Error ? error.message : "Failed to load chats"}
        </div>
      ) : chats.length === 0 ? (
        <div className="rounded-xl border border-dashed border-zinc-800 p-8 text-center text-xs text-zinc-500">
          No chats yet. Press ⌘K anywhere to start one.
        </div>
      ) : (
        <ul className="divide-y divide-zinc-800/70 overflow-hidden rounded-xl border border-zinc-800 bg-zinc-900/40">
          {chats.map((c: RunRecord) => (
            <li key={c.id} className="flex items-center">
              <button onClick={() => open(c.id)} className="min-w-0 flex-1 px-3 py-3 text-left hover:bg-zinc-900 md:py-2.5">
                <div className="truncate text-sm text-zinc-100 md:text-xs">{c.title || "(untitled)"}</div>
                <div className="mt-0.5 flex items-center gap-2 text-[10px] text-zinc-500">
                  <span className="rounded bg-zinc-800 px-1.5 py-0.5 font-mono uppercase text-[9px] text-zinc-400">
                    {c.engine === "claude" ? "claude" : "hermes"}
                  </span>
                  <span>{fmt(c.created_at)}</span>
                  {(c.status === "running" || c.status === "queued") && (
                    <span className="inline-flex items-center gap-1 text-emerald-400">
                      <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-400" /> running
                    </span>
                  )}
                </div>
              </button>
              <button
                onClick={async () => {
                  if (!window.confirm("Delete this chat?")) return;
                  setErr("");
                  try {
                    await api.frontdoorDelete(c.id);
                    qc.invalidateQueries({ queryKey: ["fd-chats"] });
                  } catch (e) {
                    setErr(e instanceof Error ? e.message : "Delete failed");
                  }
                }}
                className="flex h-11 w-11 shrink-0 items-center justify-center text-zinc-500 hover:text-rose-400 md:h-9 md:w-9"
                aria-label="Delete chat"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

const TIER_STYLE: Record<string, string> = {
  read: "bg-sky-500/10 text-sky-300",
  local: "bg-emerald-500/10 text-emerald-300",
  outward: "bg-amber-500/15 text-amber-300",
};

function ActivityTab({ isActive }: { isActive: boolean }) {
  const [client, setClient] = useState("");
  const { data: calls = [], isLoading, error } = useQuery({
    queryKey: ["mcp-calls", client],
    queryFn: () => api.mcpCalls({ limit: 200, client: client || undefined }),
    refetchInterval: isActive ? 5000 : false,
    retry: false,
  });
  const clientsQuery = useQuery({
    queryKey: ["mcp-calls", "all-clients"],
    queryFn: () => api.mcpCalls({ limit: 200 }),
    retry: false,
  });
  const clients = Array.from(new Set((clientsQuery.data ?? []).map((c) => c.client))).sort();
  const filters = ["", "external", ...clients.filter((c) => c !== "external")];

  return (
    <div className="h-full overflow-y-auto p-3 sm:p-4">
      <div className="mx-auto max-w-5xl">
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <label className="text-xs text-zinc-500" htmlFor="mcp-client">Client</label>
          <Select
            id="mcp-client"
            value={client}
            onChange={(e) => setClient(e.target.value)}
            className="rounded-lg border border-zinc-800 bg-zinc-950 px-2.5 py-2 text-xs text-zinc-100 md:py-1.5"
          >
            {filters.map((f) => (
              <option key={f} value={f}>
                {f === "" ? "All clients" : f}
              </option>
            ))}
          </Select>
          <span className="text-[10px] text-zinc-600">{calls.length} calls</span>
        </div>
        {isLoading ? (
          <div className="flex items-center gap-2 p-4 text-xs text-zinc-500">
            <Loader2 className="h-3.5 w-3.5 animate-spin" /> Loading…
          </div>
        ) : error ? (
          <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
            {error instanceof Error ? error.message : "Failed to load activity"}
          </div>
        ) : calls.length === 0 ? (
          <div className="rounded-xl border border-dashed border-zinc-800 p-8 text-center text-xs text-zinc-500">No MCP calls recorded.</div>
        ) : (
          <div className="overflow-x-auto rounded-xl border border-zinc-800">
            <table className="w-full min-w-[40rem] border-collapse text-left text-xs">
              <thead className="bg-zinc-900 text-zinc-400">
                <tr>
                  {["Time", "Client", "Tool", "Tier", "Status", "ms"].map((h) => (
                    <th key={h} className="whitespace-nowrap border-b border-zinc-800 px-3 py-2 font-semibold">{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {calls.map((c) => (
                  <tr key={c.id} className="border-b border-zinc-800/60 align-top hover:bg-zinc-900/50">
                    <td className="whitespace-nowrap px-3 py-1.5 text-zinc-400">{fmt(c.created_at)}</td>
                    <td className="max-w-[10rem] truncate px-3 py-1.5 font-mono text-zinc-300" title={c.client}>{c.client}</td>
                    <td className="px-3 py-1.5">
                      <details>
                        <summary className="cursor-pointer list-none font-mono text-zinc-100">{c.tool}</summary>
                        <pre className="mt-1 max-h-40 overflow-auto whitespace-pre-wrap break-words rounded border border-zinc-800 bg-zinc-950 p-2 font-mono text-[10px] text-zinc-400">
                          {JSON.stringify(c.args, null, 2)}
                          {c.error ? `\n\nerror: ${c.error}` : ""}
                        </pre>
                      </details>
                    </td>
                    <td className="px-3 py-1.5">
                      <span className={`rounded px-1.5 py-0.5 text-[10px] ${TIER_STYLE[c.tier] ?? "bg-zinc-800 text-zinc-300"}`}>
                        {c.tier}{c.confirmed ? " ✓" : ""}
                      </span>
                    </td>
                    <td className={`px-3 py-1.5 ${c.status === "error" || c.status === "denied" ? "text-rose-300" : c.status === "needs_confirmation" ? "text-amber-300" : "text-zinc-300"}`}>
                      {c.status}
                    </td>
                    <td className="px-3 py-1.5 text-zinc-500">{c.duration_ms}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
