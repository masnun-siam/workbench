#!/usr/bin/env bash
# Sync Claude skills and plugins from this machine (the base) to every hc machine.
#
# This machine is the only copy you edit. Each connected machine in `hc machine ls` gets:
#   ~/.claude/skills/            mirrored (--delete: edits made there are overwritten)
#   ~/.claude/plugins/cache/     mirrored (installed plugin versions)
#   ~/.claude/plugins/installed_plugins.json, known_marketplaces.json  (home paths rewritten)
#   ~/.claude/settings.json      only its "enabledPlugins" key is merged in; the rest is kept
#
# Usage: make sync-skills [MACHINE=homelab] [DRY_RUN=1]
set -euo pipefail

MACHINE="${MACHINE:-}"
DRY_RUN="${DRY_RUN:-}"
SRC="$HOME/.claude"

red() { printf '\033[31m%s\033[0m\n' "$1"; }
green() { printf '\033[32m%s\033[0m\n' "$1"; }
dim() { printf '\033[2m%s\033[0m\n' "$1"; }

command -v hc >/dev/null || { red "hc not found (needed to list machines)"; exit 1; }
command -v python3 >/dev/null || { red "python3 not found"; exit 1; }
[[ -d "$SRC" ]] || { red "No $SRC on this machine"; exit 1; }

# name<TAB>state<TAB>ssh target<TAB>via (non-empty = not plain ssh)
machines=$(hc machine ls --json | python3 -c '
import json, sys
for m in json.load(sys.stdin).get("machines", []):
    print("\t".join([m.get("name", ""), m.get("state", ""), m.get("target") or "", "via" if m.get("via") else ""]))
')
[[ -n "$machines" ]] || { dim "No hc machines. Add one with: hc machine add user@host"; exit 0; }

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

ok=0 failed=0 skipped=0
while IFS=$'\t' read -r name state target via; do
  [[ -n "$MACHINE" && "$name" != "$MACHINE" ]] && continue
  echo
  echo "== $name ($target)"
  if [[ "$state" != "connected" ]]; then dim "  skipped: $state"; skipped=$((skipped + 1)); continue; fi
  if [[ -n "$via" || -z "$target" ]]; then dim "  skipped: not reached over plain ssh"; skipped=$((skipped + 1)); continue; fi

  rhome=$(hc exec --on "$name" --timeout 20 -- printenv HOME 2>/dev/null | tr -d '\r\n')
  [[ -n "$rhome" ]] || { red "  could not read \$HOME there"; failed=$((failed + 1)); continue; }
  has_rsync=$(hc exec --on "$name" --timeout 20 -- sh -c 'command -v rsync >/dev/null && echo yes || echo no' 2>/dev/null | tr -d '\r\n')

  # Plugin manifests carry absolute paths: rewrite this home to theirs.
  mkdir -p "$tmp/$name"
  for f in installed_plugins.json known_marketplaces.json; do
    [[ -f "$SRC/plugins/$f" ]] && sed "s#$HOME/#$rhome/#g" "$SRC/plugins/$f" > "$tmp/$name/$f"
  done
  python3 -c 'import json,sys; print(json.dumps(json.load(open(sys.argv[1])).get("enabledPlugins", {})))' \
    "$SRC/settings.json" > "$tmp/$name/enabled.json" 2>/dev/null || echo '{}' > "$tmp/$name/enabled.json"

  if [[ -n "$DRY_RUN" ]]; then
    dim "  would sync skills/, plugins/cache/, plugin manifests and enabledPlugins → $target:$rhome/.claude (rsync: $has_rsync)"
    ok=$((ok + 1))
    continue
  fi

  if ! ssh -o BatchMode=yes -o ConnectTimeout=10 "$target" "mkdir -p ~/.claude/skills ~/.claude/plugins/cache"; then
    red "  ssh to $target failed"; failed=$((failed + 1)); continue
  fi

  if [[ "$has_rsync" == yes ]]; then
    rsync -a --delete --exclude .DS_Store "$SRC/skills/" "$target:.claude/skills/" &&
      rsync -a --delete --exclude .DS_Store "$SRC/plugins/cache/" "$target:.claude/plugins/cache/" ||
      { red "  rsync failed"; failed=$((failed + 1)); continue; }
  else
    dim "  rsync not installed there (sudo apt install rsync); copying with tar, files deleted here stay there"
    COPYFILE_DISABLE=1 tar -C "$SRC" --no-xattrs --exclude .DS_Store -czf - skills plugins/cache |
      ssh "$target" "tar -C ~/.claude -xzf -" ||
      { red "  tar copy failed"; failed=$((failed + 1)); continue; }
  fi

  for f in installed_plugins.json known_marketplaces.json; do
    [[ -f "$tmp/$name/$f" ]] && ssh "$target" "cat > ~/.claude/plugins/$f" < "$tmp/$name/$f"
  done

  # Merge enabledPlugins into their settings.json, keeping everything else.
  if ! ssh "$target" 'python3 -c "
import json, os, sys
p = os.path.expanduser(\"~/.claude/settings.json\")
try:
    s = json.load(open(p))
except Exception:
    s = {}
s[\"enabledPlugins\"] = json.load(sys.stdin)
json.dump(s, open(p, \"w\"), indent=2)
"' < "$tmp/$name/enabled.json"; then
    red "  could not merge enabledPlugins (python3 missing there?)"
  fi

  green "  synced"
  ok=$((ok + 1))
done <<< "$machines"

echo
echo "Done: $ok synced, $skipped skipped, $failed failed."
[[ $failed -eq 0 ]]
