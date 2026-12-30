#!/usr/bin/env bash
#
# localmind.sh — the twin's internal voice. One prompt in, one reply out.
# Usage: localmind.sh "<prompt>"
# Prints the model's reply text. Exits non-zero on ANY failure so callers
# fall back to heuristics — the awake loop must never block on the model.
#
set -u
MODEL="${LOCALMIND_MODEL:-qwen2.5:1.5b}"
PROMPT="${1:?usage: localmind.sh \"<prompt>\"}"

python3 - "$MODEL" "$PROMPT" <<'PYEOF'
import json, sys, urllib.request
model, prompt = sys.argv[1], sys.argv[2]
payload = json.dumps({
    "model": model,
    "prompt": prompt,
    "stream": False,
    "options": {"num_predict": int(__import__("os").environ.get("LOCALMIND_TOKENS", "150")), "temperature": 0.7},
}).encode()
req = urllib.request.Request(
    "http://127.0.0.1:11434/api/generate",
    data=payload,
    headers={"Content-Type": "application/json"},
)
try:
    with urllib.request.urlopen(req, timeout=60) as r:
        data = json.loads(r.read().decode())
    print((data.get("response") or "").strip())
except Exception as e:
    print("localmind: model call failed: %s" % e, file=sys.stderr)
    sys.exit(1)
PYEOF
