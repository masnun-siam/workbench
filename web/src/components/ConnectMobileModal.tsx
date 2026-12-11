import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import QRCode from "qrcode";
import {
  AlertTriangle,
  Check,
  Copy,
  Globe,
  RefreshCw,
  Shield,
  Smartphone,
  Wifi,
  X,
} from "lucide-react";
import { api } from "../api";
import type { ConnectionRoute } from "../types";

interface Props {
  open: boolean;
  onClose: () => void;
}

function routeIcon(kind: string) {
  switch (kind) {
    case "lan":
      return <Wifi className="h-3.5 w-3.5 text-emerald-400" />;
    case "tailscale_domain":
      return <Globe className="h-3.5 w-3.5 text-indigo-400" />;
    case "tailscale_ip":
      return <Shield className="h-3.5 w-3.5 text-sky-400" />;
    default:
      return <Globe className="h-3.5 w-3.5 text-zinc-400" />;
  }
}

export function ConnectMobileModal({ open, onClose }: Props) {
  const [qrDataUrl, setQrDataUrl] = useState<string>("");
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const { data, isLoading, isFetching, error, refetch } = useQuery({
    queryKey: ["connection-info"],
    queryFn: api.connectionInfo,
    enabled: open,
    staleTime: 0,
  });

  const qrPayload = useMemo(() => {
    if (!data || data.routes.length === 0) return "";
    return JSON.stringify({
      v: data.v,
      name: data.name,
      token: data.token ?? "",
      routes: data.routes.map((r) => ({
        kind: r.kind,
        label: r.label,
        url: r.url,
      })),
    });
  }, [data]);

  useEffect(() => {
    let cancelled = false;
    if (!qrPayload) {
      setQrDataUrl("");
      return;
    }
    QRCode.toDataURL(qrPayload, {
      width: 300,
      margin: 2,
      errorCorrectionLevel: "M",
      color: {
        dark: "#09090b",
        light: "#ffffff",
      },
    })
      .then((url) => {
        if (!cancelled) setQrDataUrl(url);
      })
      .catch(() => {
        if (!cancelled) setQrDataUrl("");
      });
    return () => {
      cancelled = true;
    };
  }, [qrPayload]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;

  const copyText = async (key: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey((cur) => (cur === key ? null : cur)), 1800);
    } catch {
      // ignore clipboard errors
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-xs"
      onClick={onClose}
    >
      <div
        className="w-full max-w-md rounded-xl border border-zinc-800 bg-zinc-950 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-zinc-800 px-4 py-3">
          <div className="flex items-center gap-2">
            <Smartphone className="h-4 w-4 text-indigo-400" />
            <h2 className="text-sm font-semibold text-zinc-100">
              Connect Android App
            </h2>
          </div>
          <div className="flex items-center gap-1">
            <button
              onClick={() => refetch()}
              disabled={isFetching}
              title="Refresh routes"
              className="rounded-lg p-1.5 text-zinc-400 hover:bg-zinc-900 hover:text-zinc-100 disabled:opacity-50"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${isFetching ? "animate-spin" : ""}`}
              />
            </button>
            <button
              onClick={onClose}
              className="rounded-lg p-1.5 text-zinc-400 hover:bg-zinc-900 hover:text-zinc-100"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        <div className="space-y-4 p-4">
          {isLoading ? (
            <div className="py-12 text-center text-xs text-zinc-400">
              Detecting LAN & Tailscale routes…
            </div>
          ) : error ? (
            <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-300">
              Failed to load connection info:{" "}
              {error instanceof Error ? error.message : "Unknown error"}
            </div>
          ) : data ? (
            <>
              {data.local_only && (
                <div className="flex items-start gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-200">
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
                  <div>
                    Workbench is bound to <code className="font-mono">127.0.0.1</code>{" "}
                    (local-only). Run <code className="font-mono">make up</code> so
                    your phone can reach it over Wi-Fi or Tailscale.
                  </div>
                </div>
              )}

              <div className="flex flex-col items-center gap-3">
                {data.routes.length === 0 ? (
                  <div className="flex h-56 w-56 items-center justify-center rounded-xl border border-dashed border-zinc-800 bg-zinc-900/50 p-4 text-center text-xs text-zinc-500">
                    No LAN or Tailscale routes detected on this machine.
                  </div>
                ) : qrDataUrl ? (
                  <div className="rounded-xl bg-white p-3 shadow-inner">
                    <img
                      src={qrDataUrl}
                      alt="Workbench Android pairing QR code"
                      className="h-56 w-56"
                    />
                  </div>
                ) : (
                  <div className="flex h-56 w-56 items-center justify-center rounded-xl border border-zinc-800 bg-zinc-900/50 p-4 text-center text-xs text-zinc-400">
                    Generating QR…
                  </div>
                )}

                <div className="text-center">
                  <div className="text-xs font-medium text-zinc-200">
                    {data.name}
                  </div>
                  <p className="mt-0.5 text-[11px] text-zinc-400">
                    Scan with the Workbench Android app. It automatically picks
                    the fastest reachable route (Wi-Fi LAN, Tailscale HTTPS, or
                    Tailscale IP).
                  </p>
                </div>
              </div>

              {data.routes.length > 0 && (
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <span className="text-[10px] font-semibold uppercase tracking-wider text-zinc-500">
                      Included Routes ({data.routes.length})
                    </span>
                    <button
                      onClick={() => copyText("payload", qrPayload)}
                      className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-indigo-300 hover:bg-zinc-900"
                    >
                      {copiedKey === "payload" ? (
                        <>
                          <Check className="h-3 w-3 text-emerald-400" /> Copied
                          JSON
                        </>
                      ) : (
                        <>
                          <Copy className="h-3 w-3" /> Copy pairing JSON
                        </>
                      )}
                    </button>
                  </div>

                  <div className="divide-y divide-zinc-800/80 overflow-hidden rounded-lg border border-zinc-800 bg-zinc-900/40">
                    {data.routes.map((route: ConnectionRoute) => (
                      <div
                        key={`${route.kind}-${route.url}`}
                        className="flex items-center justify-between gap-2 px-3 py-2"
                      >
                        <div className="flex min-w-0 items-center gap-2">
                          {routeIcon(route.kind)}
                          <div className="min-w-0">
                            <div className="text-[11px] font-medium text-zinc-200">
                              {route.label}
                            </div>
                            <div className="truncate font-mono text-[10px] text-zinc-400">
                              {route.url}
                            </div>
                          </div>
                        </div>
                        <button
                          onClick={() => copyText(route.url, route.url)}
                          title="Copy URL"
                          className="shrink-0 rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
                        >
                          {copiedKey === route.url ? (
                            <Check className="h-3.5 w-3.5 text-emerald-400" />
                          ) : (
                            <Copy className="h-3.5 w-3.5" />
                          )}
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {data.auth_required && (
                <p className="text-[10px] text-zinc-500">
                  The QR code includes your local bearer token so the mobile app
                  authenticates automatically across all routes.
                </p>
              )}
            </>
          ) : null}
        </div>
      </div>
    </div>
  );
}
