#!/bin/zsh
set -u

TERMINAL_ID="${1:-}"
SAFE_ID="$(printf '%s' "${TERMINAL_ID:-focused}" | tr -c 'a-zA-Z0-9_-' '_')"
PROGRESS_FILE="${2:-/tmp/rephrase-progress-${SAFE_ID}.json}"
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

write_fallback_error_progress() {
  local err_msg="$1"
  /usr/bin/python3 -c '
import json, os, sys
path, msg = sys.argv[1], sys.argv[2]
try:
    if os.path.exists(path):
        existing = json.load(open(path, encoding="utf-8"))
        if existing.get("done") is True:
            sys.exit(0)
except Exception:
    pass
payload = {
    "stage": "connecting",
    "elapsedMs": 0,
    "model": "",
    "reasoningChars": 0,
    "outputChars": 0,
    "text": f"⚠️ Failed: {msg[:180]}",
    "done": True,
    "error": msg,
}
tmp = f"{path}.{os.getpid()}.tmp"
with open(tmp, "w", encoding="utf-8") as fh:
    json.dump(payload, fh, ensure_ascii=False, indent=2)
    fh.write("\n")
os.replace(tmp, path)
' "$PROGRESS_FILE" "$err_msg" 2>/dev/null || true
}

CMD=("$HOME/.local/bin/rephrase" run --host herdr --progress-file "$PROGRESS_FILE")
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
  write_fallback_error_progress "$ERR_MSG"
  notify_err "Rephrase 提示" "$ERR_MSG"
  exit "$CODE"
fi

SUMMARY="$(printf '%s' "$OUT" | /usr/bin/python3 -c '
import json, sys
try:
    d = json.loads(sys.stdin.read())
    print(
        f"agent={d.get(\"agent\")} model={d.get(\"model\")} resolved={d.get(\"resolvedModel\")} "
        f"effort={d.get(\"effortSent\")} via={d.get(\"effortVia\")} "
        f"tier_sent={d.get(\"serviceTierSent\")} tier_ret={d.get(\"serviceTierReturned\")} "
        f"stream={d.get(\"streamingUsed\")} summary_shown={d.get(\"reasoningSummaryDisplayed\")} "
        f"stages={d.get(\"progressStages\")} orig_len={len(d.get(\"original\") or \"\")} "
        f"improved_len={len(d.get(\"improved\") or \"\")} "
        f"hydrated={len(d.get(\"hydratedTextChips\") or [])} images={len(d.get(\"reattachedImages\") or [])}"
    )
except Exception:
    print("ok")
' 2>/dev/null || echo "ok")"

log_msg "terminal=${TERMINAL_ID:-auto} exit=0 $SUMMARY"
exit 0
