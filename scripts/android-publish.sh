#!/usr/bin/env bash
# Verify the release APK is signed with the release key, then publish it to
# ~/.workbench/android/ (latest.apk + latest.json) for the server's OTA routes.
# Env: ANDROID_HOME, JAVA_HOME (optional), NOTES (optional release notes).
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
APK_DIR="${APK_DIR:-$ROOT/android/app/build/outputs/apk/release}"
APK="$APK_DIR/app-release.apk"
META="$APK_DIR/output-metadata.json"
OUT="$HOME/.workbench/android"
LOCAL_PROPS="$ROOT/android/local.properties"

die() { echo "ERROR: $*" >&2; exit 1; }

prop() { # prop <local.properties key> <env var> <default>
  local v=""
  if [ -f "$LOCAL_PROPS" ]; then
    v="$(grep -E "^[[:space:]]*$1[[:space:]]*=" "$LOCAL_PROPS" | tail -n1 | sed -E 's/^[^=]*=[[:space:]]*//' || true)"
  fi
  [ -n "$v" ] || v="${!2:-}"
  [ -n "$v" ] || v="$3"
  printf '%s' "$v"
}

STORE_FILE="$(prop workbench.release.storeFile WORKBENCH_RELEASE_STORE_FILE "$HOME/.workbench/android/release.jks")"
STORE_PASS="$(prop workbench.release.storePassword WORKBENCH_RELEASE_STORE_PASSWORD "")"
KEY_ALIAS="$(prop workbench.release.keyAlias WORKBENCH_RELEASE_KEY_ALIAS "workbench")"

[ -f "$STORE_FILE" ] || die "release keystore not found at $STORE_FILE (run: make android-keystore)"
[ -n "$STORE_PASS" ] || die "release store password not set (workbench.release.storePassword in android/local.properties or WORKBENCH_RELEASE_STORE_PASSWORD)"
[ -f "$APK" ] || die "release APK not found at $APK"
[ -f "$META" ] || die "build metadata not found at $META"

KEYTOOL="keytool"
[ -n "${JAVA_HOME:-}" ] && [ -x "$JAVA_HOME/bin/keytool" ] && KEYTOOL="$JAVA_HOME/bin/keytool"

SDK="${ANDROID_HOME:-${ANDROID_SDK_ROOT:-}}"
APKSIGNER="$(ls -d "$SDK"/build-tools/*/apksigner 2>/dev/null | sort -V | tail -n1 || true)"
[ -n "$APKSIGNER" ] || die "apksigner not found under \$ANDROID_HOME/build-tools (ANDROID_HOME=$SDK)"

APK_FP="$("$APKSIGNER" verify --print-certs "$APK" | awk -F': ' '/certificate SHA-256 digest/ {print $2; exit}' | tr -d ':' | tr 'A-F' 'a-f')"
[ -n "$APK_FP" ] || die "could not read signing certificate from $APK (apksigner verify failed)"
KEY_FP="$(KS_PASS="$STORE_PASS" "$KEYTOOL" -list -keystore "$STORE_FILE" -alias "$KEY_ALIAS" -storepass:env KS_PASS 2>/dev/null \
  | awk -F': ' '/SHA-?256/ {print $NF; exit}' | tr -d ': ' | tr 'A-F' 'a-f')"
[ -n "$KEY_FP" ] || die "could not read fingerprint of alias '$KEY_ALIAS' from $STORE_FILE (wrong password/alias?)"

if [ "$APK_FP" != "$KEY_FP" ]; then
  die "APK is NOT signed with the release key (apk=$APK_FP release=$KEY_FP). Likely debug-signed: configure the keystore and rebuild. Refusing to publish."
fi
echo "Signature OK: APK is signed with the release key ($KEY_FP)"

VERSION_CODE="$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["elements"][0]["versionCode"])' "$META")"
VERSION_NAME="$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["elements"][0]["versionName"])' "$META")"
SHA256="$(shasum -a 256 "$APK" | awk '{print $1}')"
SIZE="$(wc -c < "$APK" | tr -d ' ')"
PUBLISHED_AT="$(date -u +%Y-%m-%dT%H:%M:%SZ)"

mkdir -p "$OUT"
[ -f "$OUT/latest.apk" ] && mv -f "$OUT/latest.apk" "$OUT/previous.apk"
cp "$APK" "$OUT/latest.apk.tmp" && mv -f "$OUT/latest.apk.tmp" "$OUT/latest.apk"

python3 - "$OUT/latest.json.tmp" "$VERSION_CODE" "$VERSION_NAME" "$SHA256" "$SIZE" "${NOTES:-}" "$PUBLISHED_AT" <<'PY'
import json, sys
path, code, name, sha, size, notes, ts = sys.argv[1:]
with open(path, "w") as f:
    json.dump({"version_code": int(code), "version_name": name, "sha256": sha,
               "size": int(size), "notes": notes, "published_at": ts}, f, indent=2)
    f.write("\n")
PY
mv -f "$OUT/latest.json.tmp" "$OUT/latest.json"

echo "Published $VERSION_NAME (code $VERSION_CODE, $SIZE bytes, sha256 $SHA256) to $OUT"
