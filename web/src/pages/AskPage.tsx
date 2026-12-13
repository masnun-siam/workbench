// @ui-tokens
import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, Ban, CheckCircle2, ChevronRight, MessageSquarePlus, ShieldQuestion, Trash2, XCircle } from "lucide-react";
import { api } from "../api";
import Select from "../components/Select";
import type { FrontdoorEngine, FrontdoorModel, McpCall, RunRecord } from "../types";
import { FrontdoorChat } from "../components/FrontdoorChat";
import { EngineBadge, EngineToggle, ModelToggle } from "../components/FrontdoorModel";
import { AppLink } from "../components/ui/AppLink";
import { IconButton } from "../components/ui/IconButton";
import { EmptyState, ErrorState, NoResults } from "../components/ui/ListState";
import { PageHeader } from "../components/ui/PageHeader";
import { ListSkeleton } from "../components/ui/Skeleton";
import { Tabs } from "../components/ui/Tabs";
import { Time } from "../components/ui/Time";
import { chatTitle, groupChats, searchChats } from "../lib/askHistory";
import { useConfirm } from "../lib/confirm";
import { formatDuration } from "../lib/format";
import { useMediaQuery } from "../lib/useMediaQuery";
import { closeView, useUrlParam } from "../lib/urlState";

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

const NEW_CHAT = "new";

const button = "hit-target inline-flex items-center justify-center gap-1.5 rounded-lg px-3 text-caption font-semibold";

function useChats(isActive: boolean) {
  return useQuery({
    queryKey: ["fd-chats"],
    queryFn: () => api.frontdoorListChats(100),
    refetchInterval: isActive ? 5000 : false,
    retry: false,
  });
}

export function AskPage({ engine, onEngine, model, onModel, getContext, onLink, onOpenSettings, isActive, openChatId }: Props) {
  const [sub, setSub] = useUrlParam("sub");
  const [chat, setChat] = useUrlParam("chat");
  const activity = sub === "activity";

  // Adopt a chat handed over from the drawer; an automatic pick replaces the entry.
  const adopted = useRef<string | null>(null);
  useEffect(() => {
    if (openChatId && openChatId !== adopted.current) {
      adopted.current = openChatId;
      setChat(openChatId, { push: false });
    }
  }, [openChatId, setChat]);

  if (chat !== null) {
    return (
      <ChatView
        chat={chat}
        setChat={setChat}
        fromDrawer={chat === openChatId}
        engine={engine}
        onEngine={onEngine}
        model={model}
        onModel={onModel}
        getContext={getContext}
        onLink={onLink}
        onOpenSettings={onOpenSettings}
        isActive={isActive}
      />
    );
  }

  return (
    <div className="h-full overflow-y-auto">
      <div className={`mx-auto w-full px-3 pt-2 sm:px-4 ${activity ? "max-w-5xl" : "max-w-3xl"}`}>
        <PageHeader title="Ask" />
        <Tabs
          label="Ask views"
          value={activity ? "activity" : "history"}
          onChange={(id) => setSub(id)}
          tabs={[
            { id: "history", label: "History" },
            { id: "activity", label: "Activity" },
          ]}
        >
          <div className="py-3">
            {activity ? <ActivityTab isActive={isActive} /> : <HistoryTab isActive={isActive} onNew={() => setChat(NEW_CHAT)} onOpen={(id) => setChat(id)} />}
          </div>
        </Tabs>
      </div>
    </div>
  );
}

function ChatView({
  chat,
  setChat,
  fromDrawer,
  engine,
  onEngine,
  model,
  onModel,
  getContext,
  onLink,
  onOpenSettings,
  isActive,
}: Omit<Props, "openChatId"> & {
  chat: string;
  setChat: (v: string | null, opts?: { push?: boolean }) => void;
  fromDrawer: boolean;
}) {
  const qc = useQueryClient();
  const { data: chats = [], isLoading, isFetching } = useChats(isActive);
  const isNew = chat === NEW_CHAT;
  const chatId = isNew ? null : chat;
  const current = chatId ? chats.find((c) => c.id === chatId) : undefined;

  const back = () => {
    closeView("chat");
    qc.invalidateQueries({ queryKey: ["fd-chats"] });
  };

  if (chatId && !current && !isLoading && !isFetching && !fromDrawer) {
    return (
      <div className="mx-auto h-full max-w-3xl overflow-y-auto px-3 pt-2 sm:px-4">
        <PageHeader title="Ask" hideTitle />
        <EmptyState
          title="Chat not found"
          body="It may have been deleted."
          action={
            <button type="button" onClick={back} className={`${button} border border-line text-fg hover:bg-line`}>
              <ArrowLeft className="h-3.5 w-3.5" aria-hidden /> Back to History
            </button>
          }
        />
      </div>
    );
  }

  // Existing chat: its own engine (static). New chat: the user's choice.
  const chatEngine: FrontdoorEngine = chatId ? (current ? (current.engine === "claude" ? "claude" : "hermes") : engine) : engine;

  return (
    <div className="flex h-full flex-col">
      <PageHeader title="Ask" hideTitle />
      <div className="mx-auto flex w-full max-w-3xl shrink-0 flex-wrap items-center gap-2 border-b border-line px-3 py-2">
        <button
          type="button"
          onClick={back}
          className="hit-target inline-flex items-center gap-1 rounded-lg px-2 text-caption text-fg hover:bg-line"
        >
          <ArrowLeft className="h-3.5 w-3.5" aria-hidden /> History
        </button>
        {/* A new chat needs no title here: "New chat with" below already says it. */}
        {chatId ? (
          <span className="min-w-20 flex-1 truncate text-caption text-fg-muted">{current ? chatTitle(current) : ""}</span>
        ) : (
          <span className="flex-1" />
        )}
        {chatId ? (
          current && <EngineBadge engine={chatEngine} />
        ) : (
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-caption text-fg-muted">New chat with</span>
            <EngineToggle engine={engine} onChange={onEngine} />
          </div>
        )}
        {chatEngine === "claude" && <ModelToggle model={model} onChange={onModel} />}
      </div>
      <div className="mx-auto min-h-0 w-full max-w-3xl flex-1">
        <FrontdoorChat
          chatId={chatId}
          onChatCreated={(c) => {
            // Make the new chat known before the list refetches, so it is not "not found".
            qc.setQueryData<RunRecord[]>(["fd-chats"], (old) => [c, ...(old ?? []).filter((x) => x.id !== c.id)]);
            setChat(c.id, { push: false });
          }}
          getContext={getContext}
          onLink={onLink}
          engine={engine}
          model={model}
          onOpenSettings={onOpenSettings}
          onSwitchEngine={chatId ? undefined : onEngine}
          autoFocus
        />
      </div>
    </div>
  );
}

function HistoryTab({ isActive, onNew, onOpen }: { isActive: boolean; onNew: () => void; onOpen: (id: string) => void }) {
  const qc = useQueryClient();
  const confirm = useConfirm();
  const [query, setQuery] = useState("");
  const { data: chats = [], isLoading, error, refetch } = useChats(isActive);

  const matches = searchChats(chats, query);
  const groups = groupChats(matches, new Date());

  const remove = (c: RunRecord) =>
    confirm({
      title: "Delete chat",
      target: chatTitle(c),
      body: "This chat and its messages are removed. This cannot be undone.",
      confirmLabel: "Delete",
      danger: true,
      onConfirm: async () => {
        await api.frontdoorDelete(c.id);
        qc.invalidateQueries({ queryKey: ["fd-chats"] });
      },
    });

  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search chats"
          aria-label="Search chats"
          className="hit-target min-w-0 flex-1 rounded-lg border border-line bg-surface px-3 text-base text-fg outline-none placeholder:text-fg-muted focus:border-accent md:text-caption"
        />
        <button type="button" onClick={onNew} className={`${button} bg-accent text-surface hover:opacity-90`}>
          <MessageSquarePlus className="h-3.5 w-3.5" aria-hidden /> New chat
        </button>
      </div>
      {isLoading ? (
        <ListSkeleton label="Loading chats…" />
      ) : error ? (
        <ErrorState message={error instanceof Error ? error.message : "Failed to load chats"} onRetry={() => void refetch()} />
      ) : chats.length === 0 ? (
        <EmptyState
          title="No chats yet"
          body="Press ⌘K anywhere to start one."
          action={
            <button type="button" onClick={onNew} className={`${button} bg-accent text-surface hover:opacity-90`}>
              <MessageSquarePlus className="h-3.5 w-3.5" aria-hidden /> New chat
            </button>
          }
        />
      ) : matches.length === 0 ? (
        <NoResults query={query.trim()} onClear={() => setQuery("")} />
      ) : (
        <div className="space-y-4">
          {groups.map((g) => (
            <section key={g.label} aria-label={g.label}>
              <h2 className="mb-1.5 px-1 text-caption font-semibold uppercase tracking-wider text-fg-muted">{g.label}</h2>
              <ul className="divide-y divide-line overflow-hidden rounded-xl border border-line bg-raised/40">
                {g.chats.map((c) => (
                  <li key={c.id} className="flex items-center">
                    <button type="button" onClick={() => onOpen(c.id)} className="hit-target min-w-0 flex-1 px-3 py-2.5 text-left hover:bg-line/40">
                      <span className="block truncate text-body text-fg">{chatTitle(c)}</span>
                      <span className="mt-0.5 flex items-center gap-2">
                        <EngineBadge engine={c.engine === "claude" ? "claude" : "hermes"} />
                        {(c.status === "running" || c.status === "queued") && (
                          <span className="inline-flex items-center gap-1 text-caption text-success">
                            <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-success" aria-hidden /> running
                          </span>
                        )}
                      </span>
                    </button>
                    <Time value={c.created_at} className="shrink-0 px-2 text-caption text-fg-muted" />
                    <IconButton label={`Delete chat: ${chatTitle(c)}`} tone="danger" className="mr-1" onClick={() => void remove(c)}>
                      <Trash2 className="h-3.5 w-3.5" aria-hidden />
                    </IconButton>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      )}
    </div>
  );
}

const TIER_STYLE: Record<string, string> = {
  read: "bg-accent/10 text-accent",
  local: "bg-success/10 text-success",
  outward: "bg-warning/15 text-warning",
};

type ClientFilter = "all" | "external" | "frontdoor";
type StatusFilter = "" | "ok" | "error" | "needs_confirmation" | "denied";

const STATUS_OPTIONS: { value: StatusFilter; label: string }[] = [
  { value: "", label: "All" },
  { value: "ok", label: "OK" },
  { value: "error", label: "Error" },
  { value: "needs_confirmation", label: "Needs confirmation" },
  { value: "denied", label: "Denied" },
];

const isFrontdoor = (c: McpCall) => c.client.startsWith("frontdoor");

function StatusCell({ status }: { status: string }) {
  const map: Record<string, { Icon: typeof Ban; label: string; cls: string }> = {
    ok: { Icon: CheckCircle2, label: "OK", cls: "text-success" },
    error: { Icon: XCircle, label: "Error", cls: "text-danger" },
    needs_confirmation: { Icon: ShieldQuestion, label: "Needs confirmation", cls: "text-warning" },
    denied: { Icon: Ban, label: "Denied", cls: "text-danger" },
  };
  const m = map[status];
  if (!m) return <span className="text-fg-muted">{status}</span>;
  return (
    <span className={`inline-flex items-center gap-1 ${m.cls}`}>
      <m.Icon className="h-3.5 w-3.5 shrink-0" aria-hidden /> {m.label}
    </span>
  );
}

function ToolCell({ call }: { call: McpCall }) {
  const [open, setOpen] = useState(false);
  return (
    <div>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="hit-target inline-flex max-w-full items-center gap-1 rounded-md text-left font-mono text-fg"
      >
        <ChevronRight className={`h-3 w-3 shrink-0 transition-transform ${open ? "rotate-90" : ""}`} aria-hidden />
        <span className="min-w-0 break-all">{call.tool}</span>
      </button>
      {open && (
        <pre className="mt-1 max-h-40 overflow-auto whitespace-pre-wrap break-words rounded border border-line bg-surface p-2 font-mono text-caption text-fg-muted">
          {JSON.stringify(call.args, null, 2)}
          {call.error ? `\n\nerror: ${call.error}` : ""}
        </pre>
      )}
    </div>
  );
}

function ActivityTab({ isActive }: { isActive: boolean }) {
  const [client, setClient] = useState<ClientFilter>("all");
  const [status, setStatus] = useState<StatusFilter>("");
  const cards = useMediaQuery("(max-width: 767px)");

  const { data: calls = [], isLoading, error, refetch } = useQuery({
    queryKey: ["mcp-calls", status],
    queryFn: () => api.mcpCalls({ limit: 200, status: status || undefined }),
    refetchInterval: isActive ? 5000 : false,
    retry: false,
  });
  const { data: chats = [] } = useChats(false);
  const titles = new Map(chats.map((c) => [c.id, chatTitle(c)]));

  const shown = calls.filter((c) => (client === "all" ? true : client === "frontdoor" ? isFrontdoor(c) : !isFrontdoor(c)));

  const clientCell = (c: McpCall) => {
    if (!isFrontdoor(c)) return <span>External</span>;
    const id = c.chat_id ?? c.client.replace(/^frontdoor:?/, "");
    const label = titles.get(id) ?? "Front door";
    return c.chat_id ? (
      <AppLink tab="ask" params={{ chat: c.chat_id }} className="hit-target inline-flex items-center text-accent underline-offset-2 hover:underline">
        {label}
      </AppLink>
    ) : (
      <span>{label}</span>
    );
  };

  const tier = (c: McpCall) => (
    <span className={`rounded px-1.5 py-0.5 text-caption ${TIER_STYLE[c.tier] ?? "bg-line text-fg"}`}>
      {c.tier}
      {c.confirmed ? " ✓" : ""}
    </span>
  );

  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center gap-x-4 gap-y-2">
        <div className="flex items-center gap-2">
          <label className="text-caption text-fg-muted" htmlFor="mcp-client">
            Client
          </label>
          <Select
            id="mcp-client"
            value={client}
            onChange={(e) => setClient(e.target.value as ClientFilter)}
            className="hit-target rounded-lg border border-line bg-surface px-2.5 text-caption text-fg"
          >
            <option value="all">All</option>
            <option value="external">External</option>
            <option value="frontdoor">Front door</option>
          </Select>
        </div>
        <div className="flex items-center gap-2">
          <label className="text-caption text-fg-muted" htmlFor="mcp-status">
            Status
          </label>
          <Select
            id="mcp-status"
            value={status}
            onChange={(e) => setStatus(e.target.value as StatusFilter)}
            className="hit-target rounded-lg border border-line bg-surface px-2.5 text-caption text-fg"
          >
            {STATUS_OPTIONS.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </Select>
        </div>
        <span className="text-caption text-fg-muted">{shown.length} calls</span>
      </div>
      {isLoading ? (
        <ListSkeleton label="Loading activity…" />
      ) : error ? (
        <ErrorState message={error instanceof Error ? error.message : "Failed to load activity"} onRetry={() => void refetch()} />
      ) : shown.length === 0 ? (
        <EmptyState
          title={client === "all" && !status ? "No MCP calls recorded" : "No calls match these filters"}
          action={
            client === "all" && !status ? undefined : (
              <button
                type="button"
                onClick={() => {
                  setClient("all");
                  setStatus("");
                }}
                className={`${button} border border-line text-fg hover:bg-line`}
              >
                Clear filters
              </button>
            )
          }
        />
      ) : cards ? (
        <ul className="space-y-2">
          {shown.map((c) => (
            <li key={c.id} className="space-y-1.5 rounded-xl border border-line bg-raised/40 p-3 text-caption">
              <ToolCell call={c} />
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <StatusCell status={c.status} />
                {tier(c)}
                <Time value={c.created_at} className="text-fg-muted" />
              </div>
              <div className="flex flex-wrap items-center gap-x-3 text-fg-muted">
                <span className="text-fg">{clientCell(c)}</span>
                <span>Duration {formatDuration(c.duration_ms)}</span>
              </div>
            </li>
          ))}
        </ul>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-line">
          <table className="w-full border-collapse text-left text-caption">
            <thead className="bg-raised text-fg-muted">
              <tr>
                {["Time", "Client", "Tool", "Tier", "Status", "Duration"].map((h) => (
                  <th key={h} scope="col" className="whitespace-nowrap border-b border-line px-3 py-2 font-semibold">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {shown.map((c) => (
                <tr key={c.id} className="border-b border-line align-top hover:bg-raised/50">
                  <td className="whitespace-nowrap px-3 py-1.5 text-fg-muted">
                    <Time value={c.created_at} />
                  </td>
                  <td className="max-w-[12rem] truncate px-3 py-1.5 text-fg">{clientCell(c)}</td>
                  <td className="px-3 py-1.5">
                    <ToolCell call={c} />
                  </td>
                  <td className="px-3 py-1.5">{tier(c)}</td>
                  <td className="px-3 py-1.5">
                    <StatusCell status={c.status} />
                  </td>
                  <td className="whitespace-nowrap px-3 py-1.5 text-fg-muted">{formatDuration(c.duration_ms)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
