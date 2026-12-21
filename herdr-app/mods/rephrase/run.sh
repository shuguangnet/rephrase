#!/bin/zsh
set -u

TERMINAL_ID="${1:-}"
export LANG="en_US.UTF-8"
export LC_CTYPE="UTF-8"
export PATH="$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:$PATH"

sleep 0.08

log_msg() {
  printf '[%s] %s\n' "$(date '+%H:%M:%S')" "$*" >> /tmp/rephrase-herdr.log
}

notify_err() {
  local title="$1"
  local msg
  msg="$(printf '%s' "$2" | head -c 180 | tr '\n"' '  ')"
  /usr/bin/osascript -e "display notification \"$msg\" with title \"$title\"" >/dev/null 2>&1 || true
}

CMD=("$HOME/.local/bin/rephrase" run --host herdr)
[ -n "$TERMINAL_ID" ] && CMD+=(--block "$TERMINAL_ID")

OUT="$("${CMD[@]}" 2>&1)"
CODE=$?

if [ "$CODE" -ne 0 ]; then
  log_msg "terminal=${TERMINAL_ID:-auto} exit=$CODE $OUT"
  ERR_MSG="$(printf '%s' "$OUT" | /usr/bin/python3 -c '
import json, sys
raw = sys.stdin.read().strip()
try:
    d = json.loads(raw)
    print(d.get("error") or raw)
except Exception:
    print(raw)
' 2>/dev/null || printf '%s' "$OUT")"
  notify_err "Rephrase 提示" "$ERR_MSG"
  exit "$CODE"
fi

SUMMARY="$(printf '%s' "$OUT" | /usr/bin/python3 -c '
import json, sys
try:
    d = json.loads(sys.stdin.read())
    print(f"agent={d.get(\"agent\")} orig_len={len(d.get(\"original\") or \"\")} improved_len={len(d.get(\"improved\") or \"\")} hydrated={len(d.get(\"hydratedTextChips\") or [])} images={len(d.get(\"reattachedImages\") or [])}")
except Exception:
    print("ok")
' 2>/dev/null || echo "ok")"

log_msg "terminal=${TERMINAL_ID:-auto} exit=0 $SUMMARY"
exit 0
