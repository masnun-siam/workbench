// @ui-tokens
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, Loader2, Pencil, PlugZap, Plus, Trash2, XCircle } from "lucide-react";
import { api } from "../api";
import { useConfirm } from "../lib/confirm";
import type { MailAccountConfig, MailAccountInput, MailCheck, MailConfig, MailSecurity, MailServer } from "../types";
import Select from "./Select";
import { Field } from "./ui/Field";
import { Switch } from "./ui/Switch";
import { Callout, SettingsCard, dangerBtn, inputCls, monoInputCls, primaryBtn, secondaryBtn } from "./settings/SettingsParts";

type Draft = MailAccountInput & {
  /** Fixed once created: templates and message ids refer to it. */
  name: string;
  isNew: boolean;
  rawPassword: boolean;
};

const NO_MAILBOXES = { sent: "", drafts: "", trash: "", archive: "" };
const server = (host: string, port: number, security: MailSecurity): MailServer => ({ host, port, security });

const EMPTY: Draft = {
  name: "",
  isNew: true,
  rawPassword: false,
  email: "",
  display_name: "",
  default: false,
  login: "",
  auth: "plain",
  password_command: "",
  imap: server("", 993, "tls"),
  smtp: server("", 465, "tls"),
  mailboxes: NO_MAILBOXES,
  save_copy: true,
};

type Preset = Pick<Draft, "imap" | "smtp" | "mailboxes" | "save_copy">;
const PRESETS: Record<string, { label: string; values: Preset }> = {
  gmail: {
    label: "Gmail (app password)",
    values: {
      imap: server("imap.gmail.com", 993, "tls"),
      smtp: server("smtp.gmail.com", 465, "tls"),
      mailboxes: { ...NO_MAILBOXES, archive: "[Gmail]/All Mail" },
      // Gmail files what it sends in Sent Mail itself.
      save_copy: false,
    },
  },
  fastmail: {
    label: "Fastmail (app password)",
    values: {
      imap: server("imap.fastmail.com", 993, "tls"),
      smtp: server("smtp.fastmail.com", 465, "tls"),
      mailboxes: NO_MAILBOXES,
      save_copy: true,
    },
  },
  icloud: {
    label: "iCloud (app password)",
    values: {
      imap: server("imap.mail.me.com", 993, "tls"),
      smtp: server("smtp.mail.me.com", 587, "starttls"),
      mailboxes: NO_MAILBOXES,
      save_copy: true,
    },
  },
};

const DEFAULT_PORTS: Record<"imap" | "smtp", Record<MailSecurity, number>> = {
  imap: { tls: 993, starttls: 143, none: 143 },
  smtp: { tls: 465, starttls: 587, none: 25 },
};

const toDraft = (a: MailAccountConfig): Draft => ({
  ...EMPTY,
  ...a,
  imap: a.imap ?? EMPTY.imap,
  smtp: a.smtp ?? EMPTY.smtp,
  isNew: false,
  rawPassword: a.raw_password,
});

const message = (e: unknown, fallback: string) => (e instanceof Error ? e.message : fallback);

/**
 * The mail accounts Himalaya uses, stored in its config file on the hub. Workbench never sees a
 * password: each account has a command that prints it (Bitwarden, a keychain…).
 */
export function MailAccountsCard() {
  const qc = useQueryClient();
  const confirm = useConfirm();
  const { data, error: loadErr } = useQuery({ queryKey: ["mail-config"], queryFn: api.mailConfig });
  const [draft, setDraft] = useState<Draft | null>(null);
  const [provider, setProvider] = useState("");
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState("");
  const [checks, setChecks] = useState<Record<string, MailCheck | "busy">>({});

  const apply = (config: MailConfig) => {
    qc.setQueryData(["mail-config"], config);
    qc.invalidateQueries({ queryKey: ["mail-accounts"] });
  };

  const check = async (name: string) => {
    setChecks((c) => ({ ...c, [name]: "busy" }));
    let result: MailCheck;
    try {
      result = await api.checkMailAccount(name);
    } catch (e) {
      result = { account: name, ok: false, backends: [{ backend: "himalaya", ok: false, error: message(e, "The test failed") }] };
    }
    setChecks((c) => ({ ...c, [name]: result }));
  };

  const save = async () => {
    if (!draft) return;
    const name = draft.name.trim();
    if (!name) return setErr("Name is required");
    if (draft.isNew && data?.accounts.some((a) => a.name === name)) return setErr(`There is already an account called ${name}`);
    setSaving(true);
    setErr("");
    try {
      const { name: _name, isNew: _isNew, rawPassword: _raw, ...input } = draft;
      apply(await api.saveMailAccount(name, { ...input, login: input.login.trim() || input.email.trim() }));
      setDraft(null);
      void check(name);
    } catch (e) {
      setErr(message(e, "Could not save the account"));
    } finally {
      setSaving(false);
    }
  };

  const remove = async (a: MailAccountConfig) => {
    const ok = await confirm({
      title: "Delete mail account",
      target: a.name,
      body: "Workbench stops reading and sending from it. The mailbox itself is not touched. Templates that use it need another account.",
      confirmLabel: "Delete",
      danger: true,
    });
    if (!ok) return;
    setErr("");
    try {
      apply(await api.deleteMailAccount(a.name));
    } catch (e) {
      setErr(message(e, "Could not delete the account"));
    }
  };

  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => setDraft((d) => d && { ...d, [k]: v });
  const accounts = data?.accounts ?? [];

  return (
    <SettingsCard
      title="Accounts"
      description={
        <>
          Used through Himalaya{data?.version ? ` ${data.version}` : ""}. Saved in{" "}
          <code className="break-all font-mono">{data?.config_path ?? "~/.config/himalaya/config.toml"}</code> on the hub.
        </>
      }
      actions={
        !draft && (
          <button
            type="button"
            className={secondaryBtn}
            onClick={() => {
              setErr("");
              setProvider("");
              setDraft(EMPTY);
            }}
          >
            <Plus className="h-3.5 w-3.5" aria-hidden /> Add account
          </button>
        )
      }
    >
      {loadErr && <Callout tone="danger">{message(loadErr, "Could not load the mail accounts")}</Callout>}
      {data?.problem && <Callout>{data.problem}</Callout>}
      {err && <Callout tone="danger">{err}</Callout>}
      {data && accounts.length === 0 && !draft && !data.problem && (
        <p className="text-caption text-fg-muted">No accounts yet. Add one to read and send email from Workbench.</p>
      )}

      <ul className="space-y-2">
        {accounts.map((a) => (
          <li key={a.name} className="space-y-2 rounded-lg border border-line bg-surface p-3">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="min-w-0 space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-body font-medium text-fg">{a.name}</span>
                  {a.default && <span className="rounded-full bg-accent/15 px-2 py-0.5 text-caption text-accent">Default</span>}
                </div>
                <div className="break-all text-caption text-fg-muted">{a.email}</div>
                <div className="break-all font-mono text-caption text-fg-muted">
                  {[a.imap?.host, a.smtp?.host].filter(Boolean).join(" · ") || "No IMAP or SMTP server"}
                </div>
              </div>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  className={secondaryBtn}
                  disabled={checks[a.name] === "busy"}
                  onClick={() => check(a.name)}
                  aria-label={`Test ${a.name}`}
                >
                  {checks[a.name] === "busy" ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
                  ) : (
                    <PlugZap className="h-3.5 w-3.5" aria-hidden />
                  )}{" "}
                  Test
                </button>
                <button
                  type="button"
                  className={secondaryBtn}
                  onClick={() => {
                    setErr("");
                    setDraft(toDraft(a));
                  }}
                  aria-label={`Edit ${a.name}`}
                >
                  <Pencil className="h-3.5 w-3.5" aria-hidden /> Edit
                </button>
                <button type="button" className={dangerBtn} onClick={() => remove(a)} aria-label={`Delete ${a.name}`}>
                  <Trash2 className="h-3.5 w-3.5" aria-hidden /> Delete
                </button>
              </div>
            </div>
            {a.raw_password && (
              <Callout>The config file holds this password in the clear. Edit the account and give a password command to remove it.</Callout>
            )}
            <CheckResult check={checks[a.name]} />
          </li>
        ))}
      </ul>

      {draft && (
        <form
          className="space-y-3 rounded-lg border border-line bg-surface p-3"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <h4 className="text-body font-semibold text-fg">{draft.isNew ? "New account" : `Edit ${draft.name}`}</h4>
          {draft.isNew && (
            <Field label="Provider" help="Fills in the servers below.">
              <Select
                className={inputCls}
                value={provider}
                onChange={(e) => {
                  setProvider(e.target.value);
                  const preset = PRESETS[e.target.value];
                  setDraft((d) => d && { ...d, ...(preset?.values ?? { imap: EMPTY.imap, smtp: EMPTY.smtp, mailboxes: NO_MAILBOXES, save_copy: true }) });
                }}
              >
                <option value="">Other</option>
                {Object.entries(PRESETS).map(([id, p]) => (
                  <option key={id} value={id}>
                    {p.label}
                  </option>
                ))}
              </Select>
            </Field>
          )}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {draft.isNew && (
              <Field label="Name" required help="Short, no spaces. It cannot be changed later.">
                <input className={inputCls} value={draft.name} onChange={(e) => set("name", e.target.value)} placeholder="work" />
              </Field>
            )}
            <Field label="Email" required>
              <input className={inputCls} type="email" value={draft.email} onChange={(e) => set("email", e.target.value)} />
            </Field>
            <Field label="Sender name">
              <input className={inputCls} value={draft.display_name} onChange={(e) => set("display_name", e.target.value)} />
            </Field>
            <Field label="Login" help="Leave empty to use the email address.">
              <input className={inputCls} autoComplete="off" value={draft.login} onChange={(e) => set("login", e.target.value)} />
            </Field>
          </div>
          <Field
            label="Password command"
            required
            help="Not the password: a command the hub runs that prints it, without asking anything. With bw, the hub needs an unlocked BW_SESSION; rbw keeps its own agent."
          >
            <input
              className={monoInputCls}
              autoComplete="off"
              spellCheck={false}
              value={draft.password_command}
              onChange={(e) => set("password_command", e.target.value)}
              placeholder="rbw get my-mail or bw get password my-mail"
            />
          </Field>
          <ServerFields label="IMAP" proto="imap" value={draft.imap} onChange={(v) => set("imap", v)} />
          <ServerFields label="SMTP" proto="smtp" value={draft.smtp} onChange={(v) => set("smtp", v)} />

          <details className="space-y-3">
            <summary className="cursor-pointer text-caption font-medium text-fg-muted">Sign-in method and mailbox names</summary>
            <div className="grid grid-cols-1 gap-3 pt-3 sm:grid-cols-2">
              <Field label="Sign-in method" help="Change it if the server refuses PLAIN.">
                <Select className={inputCls} value={draft.auth} onChange={(e) => set("auth", e.target.value)}>
                  {[...new Set(["plain", "login", "scram-sha-256", draft.auth])].map((m) => (
                    <option key={m} value={m}>
                      {m.toUpperCase()}
                    </option>
                  ))}
                </Select>
              </Field>
              {(["sent", "drafts", "trash", "archive"] as const).map((role) => (
                <Field key={role} label={`${role[0].toUpperCase()}${role.slice(1)} mailbox`} help="Empty: what the server announces.">
                  <input
                    className={monoInputCls}
                    value={draft.mailboxes[role]}
                    onChange={(e) => set("mailboxes", { ...draft.mailboxes, [role]: e.target.value })}
                  />
                </Field>
              ))}
            </div>
          </details>
          <Switch
            label="Save a copy of sent email"
            description="Turn off when the provider does it itself, as Gmail does."
            checked={draft.save_copy}
            onChange={(v) => set("save_copy", v)}
          />
          <Switch
            label="Default account"
            description="Used when an email names no account."
            checked={draft.default}
            onChange={(v) => set("default", v)}
          />
          <div className="flex gap-2">
            <button type="submit" className={primaryBtn} disabled={saving}>
              {saving ? "Saving..." : draft.isNew ? "Add account" : "Save account"}
            </button>
            <button
              type="button"
              className={secondaryBtn}
              disabled={saving}
              onClick={() => {
                setDraft(null);
                setErr("");
              }}
            >
              Cancel
            </button>
          </div>
        </form>
      )}
    </SettingsCard>
  );
}

function ServerFields({
  label,
  proto,
  value,
  onChange,
}: {
  label: string;
  proto: "imap" | "smtp";
  value: MailServer;
  onChange: (v: MailServer) => void;
}) {
  return (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
      <Field label={`${label} server`} required className="sm:col-span-2">
        <input
          className={monoInputCls}
          value={value.host}
          onChange={(e) => onChange({ ...value, host: e.target.value })}
          placeholder={`${proto}.example.com`}
        />
      </Field>
      <Field label={`${label} port`} required>
        <input
          className={monoInputCls}
          inputMode="numeric"
          value={value.port || ""}
          onChange={(e) => onChange({ ...value, port: Math.min(65535, Number(e.target.value.replace(/\D/g, ""))) })}
        />
      </Field>
      <Field label={`${label} encryption`}>
        <Select
          className={inputCls}
          value={value.security}
          onChange={(e) => {
            const security = e.target.value as MailSecurity;
            onChange({ ...value, security, port: DEFAULT_PORTS[proto][security] });
          }}
        >
          <option value="tls">TLS</option>
          <option value="starttls">STARTTLS</option>
          <option value="none">None (local only)</option>
        </Select>
      </Field>
    </div>
  );
}

function CheckResult({ check }: { check: MailCheck | "busy" | undefined }) {
  if (!check) return null;
  if (check === "busy") return <p role="status" className="text-caption text-fg-muted">Signing in...</p>;
  return (
    <ul role="status" className="space-y-1 text-caption">
      {check.backends.map((b) => (
        <li key={b.backend} className={`flex items-start gap-1.5 ${b.ok ? "text-success" : "text-danger"}`}>
          {b.ok ? (
            <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
          ) : (
            <XCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
          )}
          <span className="min-w-0 break-words">
            {b.backend.toUpperCase()} {b.ok ? "signed in" : `failed: ${b.error ?? "no reason given"}`}
          </span>
        </li>
      ))}
    </ul>
  );
}
