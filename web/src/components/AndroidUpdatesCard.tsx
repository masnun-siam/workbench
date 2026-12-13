import { useEffect, useState } from "react";
import { api } from "../api";
import type { AndroidStatus } from "../types";

const fmt = (iso?: string) => {
  if (!iso) return "never";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString();
};

/** Android app OTA updates: what is published and what the phone last reported. */
export function AndroidUpdatesCard() {
  const [status, setStatus] = useState<AndroidStatus | null>(null);
  const [err, setErr] = useState("");

  useEffect(() => {
    const refresh = () =>
      api
        .androidStatus()
        .then((s) => {
          setStatus(s);
          setErr("");
        })
        .catch((e) => setErr(e instanceof Error ? e.message : String(e)));
    refresh();
    const t = setInterval(refresh, 15000);
    return () => clearInterval(t);
  }, []);

  const pub = status?.published ?? null;
  const dev = status?.device ?? null;
  const pending = !!pub && !!dev && dev.version_code < pub.version_code;

  return (
    <div className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-3 sm:p-5 space-y-3">
      <h2 className="text-xs font-semibold uppercase tracking-wider text-zinc-400">Android app updates</h2>
      {err && <p className="text-xs text-red-400">{err}</p>}
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-xs text-zinc-300">
        <dt className="text-zinc-500">Published</dt>
        <dd className="font-mono">
          {pub ? `${pub.version_name} (code ${pub.version_code}) · ${fmt(pub.published_at)}` : "nothing published (run make android-publish)"}
        </dd>
        <dt className="text-zinc-500">On device</dt>
        <dd className="font-mono">
          {dev ? `${dev.version_name} (code ${dev.version_code}) · checked ${fmt(dev.checked_at)}` : "no device has checked in yet"}
        </dd>
      </dl>
      {pending && (
        <p className="text-xs text-amber-400">Update pending: the device will install the new build on its next check.</p>
      )}
    </div>
  );
}
