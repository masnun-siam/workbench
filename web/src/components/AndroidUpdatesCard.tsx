// @ui-tokens
import { useQuery } from "@tanstack/react-query";
import { Loader2, RefreshCw } from "lucide-react";
import { api } from "../api";
import { Time } from "./ui/Time";
import { EmptyState } from "./ui/ListState";
import { SettingsCard, SaveHint, secondaryBtn } from "./settings/SettingsParts";

/** "1.4.2-dirty" → the clean name and whether it is an unreleased build. */
function splitVersion(name: string) {
  const unreleased = /-dirty$/.test(name);
  return { name: unreleased ? name.replace(/-dirty$/, "") : name, unreleased };
}

function VersionLabel({ versionName, versionCode }: { versionName: string; versionCode: number }) {
  const v = splitVersion(versionName);
  return (
    <span>
      Version {v.name}, build {versionCode}
      {v.unreleased && (
        <span className="ml-2 rounded-full border border-warning/30 bg-warning/10 px-2 py-0.5 text-caption text-warning">
          unreleased build
        </span>
      )}
    </span>
  );
}

/** Android app OTA updates: what is published and what the phone last reported. */
export function AndroidUpdatesCard() {
  const { data: status, error, isFetching, refetch } = useQuery({
    queryKey: ["android-status"],
    queryFn: api.androidStatus,
  });

  const pub = status?.published ?? null;
  const dev = status?.device ?? null;
  const pending = !!pub && !!dev && dev.version_code < pub.version_code;

  return (
    <SettingsCard
      title="Android app updates"
      description="What is published for the phone and what it last reported."
      actions={
        <button type="button" onClick={() => void refetch()} disabled={isFetching} className={secondaryBtn}>
          {isFetching ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
          ) : (
            <RefreshCw className="h-3.5 w-3.5" aria-hidden />
          )}
          Check now
        </button>
      }
    >
      <SaveHint mode="immediate" />
      {error && <p className="text-caption text-danger">{error instanceof Error ? error.message : String(error)}</p>}
      {status && !pub ? (
        <EmptyState
          title="Nothing published yet"
          body={
            <>
              Run <code className="font-mono text-fg">make android-publish</code> to publish an APK for the phone to
              install.
            </>
          }
        />
      ) : (
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-caption text-fg">
          <dt className="text-fg-muted">Published</dt>
          <dd>
            {pub ? (
              <>
                <VersionLabel versionName={pub.version_name} versionCode={pub.version_code} /> ·{" "}
                <Time value={pub.published_at} />
              </>
            ) : (
              "—"
            )}
          </dd>
          <dt className="text-fg-muted">On device</dt>
          <dd>
            {dev ? (
              <>
                <VersionLabel versionName={dev.version_name} versionCode={dev.version_code} /> · checked{" "}
                <Time value={dev.checked_at} />
              </>
            ) : (
              "No device has checked in yet"
            )}
          </dd>
        </dl>
      )}
      {pending && (
        <p className="text-caption text-warning">
          Update pending: the device will install the new build on its next check.
        </p>
      )}
    </SettingsCard>
  );
}
