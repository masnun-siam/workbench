// @ui-tokens
import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import QRCode from "qrcode";
import {
  AlertTriangle,
  Check,
  Copy,
  Eye,
  EyeOff,
  Globe,
  RefreshCw,
  Shield,
  Smartphone,
  Wifi,
  X,
} from "lucide-react";
import { api } from "../api";
import { Dialog } from "./ui/Dialog";
import { IconButton } from "./ui/IconButton";
import type { ConnectionRoute } from "../types";

interface Props {
  open: boolean;
  onClose: () => void;
}

function routeIcon(kind: string) {
  switch (kind) {
    case "lan":
      return <Wifi className="h-3.5 w-3.5 text-success" />;
    case "tailscale_domain":
      return <Globe className="h-3.5 w-3.5 text-accent" />;
    case "tailscale_ip":
      return <Shield className="h-3.5 w-3.5 text-accent" />;
    default:
      return <Globe className="h-3.5 w-3.5 text-fg-muted" />;
  }
}

export function ConnectMobileModal({ open, onClose }: Props) {
  const [qrDataUrl, setQrDataUrl] = useState<string>("");
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [revealed, setRevealed] = useState(false);

  // The QR carries the bearer token: blurred again whenever the modal closes.
  useEffect(() => {
    if (!open) setRevealed(false);
  }, [open]);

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
    <Dialog open={open} onClose={onClose} label="Connect Android app" hideHeader>
      <div>
        <div className="flex items-center justify-between border-b border-line px-4 py-3">
          <div className="flex items-center gap-2">
            <Smartphone className="h-4 w-4 text-accent" />
            <h2 className="text-body font-semibold text-fg">
              Connect Android app
            </h2>
          </div>
          <div className="flex items-center gap-1">
            <IconButton label="Refresh routes" onClick={() => refetch()} disabled={isFetching}>
              <RefreshCw className={`h-3.5 w-3.5 ${isFetching ? "animate-spin" : ""}`} aria-hidden />
            </IconButton>
            <IconButton label="Close" onClick={onClose}>
              <X className="h-4 w-4" aria-hidden />
            </IconButton>
          </div>
        </div>

        <div className="space-y-4 p-4">
          {isLoading ? (
            <div className="py-12 text-center text-caption text-fg-muted">
              Detecting LAN & Tailscale routes…
            </div>
          ) : error ? (
            <div className="rounded-lg border border-danger/30 bg-danger/10 p-3 text-caption text-danger">
              Failed to load connection info:{" "}
              {error instanceof Error ? error.message : "Unknown error"}
            </div>
          ) : data ? (
            <>
              {data.local_only && (
                <div className="flex items-start gap-2 rounded-lg border border-warning/30 bg-warning/10 p-3 text-caption text-warning">
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning" />
                  <div>
                    Workbench is bound to <code className="font-mono">127.0.0.1</code>{" "}
                    (local-only). Run <code className="font-mono">make up</code> so
                    your phone can reach it over Wi-Fi or Tailscale.
                  </div>
                </div>
              )}

              <div className="flex flex-col items-center gap-3">
                {data.routes.length === 0 ? (
                  <div className="flex h-56 w-56 items-center justify-center rounded-xl border border-dashed border-line bg-raised p-4 text-center text-caption text-fg-muted">
                    No LAN or Tailscale routes detected on this machine.
                  </div>
                ) : qrDataUrl ? (
                  <>
                    <div className="flex w-full max-w-xs items-start gap-2 rounded-lg border border-warning/30 bg-warning/10 p-3 text-caption text-warning">
                      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
                      <span>Anyone who scans this can use your Workbench token.</span>
                    </div>
                    <div className="relative rounded-xl bg-white p-3 shadow-inner">
                      <img
                        src={qrDataUrl}
                        alt="Workbench Android pairing QR code"
                        aria-hidden={!revealed}
                        className={`h-56 w-56 transition ${revealed ? "" : "blur-md"}`}
                      />
                    </div>
                    <button
                      type="button"
                      aria-pressed={revealed}
                      onClick={() => setRevealed((v) => !v)}
                      className="hit-target inline-flex items-center gap-1.5 rounded-lg border border-line px-3 text-caption font-medium text-fg hover:bg-line"
                    >
                      {revealed ? <EyeOff className="h-3.5 w-3.5" aria-hidden /> : <Eye className="h-3.5 w-3.5" aria-hidden />}
                      {revealed ? "Hide QR code" : "Reveal QR code"}
                    </button>
                  </>
                ) : (
                  <div className="flex h-56 w-56 items-center justify-center rounded-xl border border-line bg-raised p-4 text-center text-caption text-fg-muted">
                    Generating QR…
                  </div>
                )}

                <div className="text-center">
                  <div className="text-caption font-medium text-fg">
                    {data.name}
                  </div>
                  <p className="mt-0.5 text-caption text-fg-muted">
                    Scan with the Workbench Android app. It automatically picks
                    the fastest reachable route (Wi-Fi LAN, Tailscale HTTPS, or
                    Tailscale IP).
                  </p>
                </div>
              </div>

              {data.routes.length > 0 && (
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <span className="text-caption font-semibold text-fg-muted">
                      Included Routes ({data.routes.length})
                    </span>
                    {revealed && (
                    <button
                      onClick={() => copyText("payload", qrPayload)}
                      className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-caption text-accent hover:bg-line"
                    >
                      {copiedKey === "payload" ? (
                        <>
                          <Check className="h-3 w-3 text-success" /> Copied
                          JSON
                        </>
                      ) : (
                        <>
                          <Copy className="h-3 w-3" /> Copy pairing JSON
                        </>
                      )}
                    </button>
                    )}
                  </div>

                  <div className="divide-y divide-line overflow-hidden rounded-lg border border-line bg-raised">
                    {data.routes.map((route: ConnectionRoute) => (
                      <div
                        key={`${route.kind}-${route.url}`}
                        className="flex items-center justify-between gap-2 px-3 py-2"
                      >
                        <div className="flex min-w-0 items-center gap-2">
                          {routeIcon(route.kind)}
                          <div className="min-w-0">
                            <div className="text-caption font-medium text-fg">
                              {route.label}
                            </div>
                            <div className="truncate font-mono text-caption text-fg-muted">
                              {route.url}
                            </div>
                          </div>
                        </div>
                        <button
                          onClick={() => copyText(route.url, route.url)}
                          title="Copy URL"
                          className="shrink-0 rounded p-1 text-fg-muted hover:bg-line hover:text-fg"
                        >
                          {copiedKey === route.url ? (
                            <Check className="h-3.5 w-3.5 text-success" />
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
                <p className="text-caption text-fg-muted">
                  The QR code includes your local bearer token so the mobile app
                  authenticates automatically across all routes.
                </p>
              )}
            </>
          ) : null}
        </div>
      </div>
    </Dialog>
  );
}
