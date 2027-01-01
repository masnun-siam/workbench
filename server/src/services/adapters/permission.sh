# PermissionRequest hook of a Workbench run: offers the prompt to Workbench and waits for its answer.
# The dialog stays usable in the terminal meanwhile; whichever answers first wins.
d="${CLAUDE_PLUGIN_ROOT}/../permissions"
[ -d "$d" ] || exit 0
r="$d/$(date +%s)-$$"
cat > "$r.tmp" || exit 0
# These have their own pickers, with more choices than allow or deny.
if grep -qE '"tool_name" *: *"(AskUserQuestion|ExitPlanMode)"' "$r.tmp"; then
  rm -f "$r.tmp"
  exit 0
fi
mv -f "$r.tmp" "$r.json"
p=$PPID
g=$(ps -o ppid= -p "$p" 2>/dev/null | tr -d ' ')
case "$g" in '' | 0 | 1) g=$p ;; esac
# Workbench removes the request once the prompt is settled some other way.
while [ -f "$r.json" ]; do
  if [ -f "$r.answer" ]; then
    cat "$r.answer"
    rm -f "$r.json" "$r.answer"
    exit 0
  fi
  if ! kill -0 "$p" 2>/dev/null || ! kill -0 "$g" 2>/dev/null; then
    rm -f "$r.json"
    exit 0
  fi
  sleep 0.3
done
exit 0
