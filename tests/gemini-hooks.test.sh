#!/usr/bin/env bash
# Exercise the Antigravity CLI hooks.json merge in isolated homes.
set -u
WB_SRC=$(cd "$(dirname "$0")/.." && pwd)
. "$WB_SRC/tests/harness.sh"
if ! command -v chezmoi >/dev/null; then echo "chezmoi not installed; skipped"; exit 0; fi
if ! command -v jq >/dev/null; then echo "jq not installed; skipped"; exit 0; fi
T_DIR=$(cd -P "$(mktemp -d)" && pwd)
trap t_cleanup EXIT
H=$T_DIR/home
mkdir -p "$H/.gemini/config"
apply_hooks() {
  HOME="$H" chezmoi apply --source "$WB_SRC" --destination "$H" --no-tty \
    --cache "$H/.cache" --persistent-state "$H/.state" "$H/.gemini/config/hooks.json"
}
assert "fresh machine receives terminal-bell Stop hook" apply_hooks
assert "new hooks.json defines a valid terminal-bell Stop command" jq -e '
  .["terminal-bell"].Stop | length == 1 and
  .[0].type == "command" and
  (.[0].command | contains("pane_tty")) and
  .[0].timeout == 5
' "$H/.gemini/config/hooks.json"
assert "Stop hook command returns stop decision JSON" bash -c '
  cmd=$(jq -r ".[\"terminal-bell\"].Stop[0].command" "$1")
  out=$(printf "{\"terminationReason\":\"NO_TOOL_CALL\"}" | TMUX_PANE="" sh -c "$cmd")
  printf "%s" "$out" | jq -e ".decision == \"stop\""
' _ "$H/.gemini/config/hooks.json"
cat > "$H/.gemini/config/hooks.json" <<'JSON'
{
  "local-lint": {
    "PostToolUse": [
      {
        "matcher": "run_command",
        "hooks": [
          {
            "type": "command",
            "command": "./scripts/lint.sh"
          }
        ]
      }
    ]
  }
}
JSON
assert "existing hooks.json merges successfully" apply_hooks
assert "unmanaged local hooks survive alongside terminal-bell" jq -e '
  .["local-lint"].PostToolUse[0].matcher == "run_command" and
  .["terminal-bell"].Stop[0].type == "command"
' "$H/.gemini/config/hooks.json"
cp "$H/.gemini/config/hooks.json" "$T_DIR/expected"
assert "second apply succeeds" apply_hooks
assert "matching hooks.json remains byte-for-byte unchanged" cmp -s "$T_DIR/expected" "$H/.gemini/config/hooks.json"
printf '{invalid\n' > "$H/.gemini/config/hooks.json"
cp "$H/.gemini/config/hooks.json" "$T_DIR/invalid"
refute "invalid JSON aborts the merge" apply_hooks
assert "invalid input is not overwritten" cmp -s "$T_DIR/invalid" "$H/.gemini/config/hooks.json"
t_done
