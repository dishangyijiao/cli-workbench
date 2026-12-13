#!/usr/bin/env bash
# Claude Code mods: a local marketplace under home/dot_claude/workbench-mods, deployed to ~/.claude/workbench-mods.
set -u
WB_SRC=$(cd "$(dirname "$0")/.." && pwd)
. "$WB_SRC/tests/harness.sh"
if ! command -v chezmoi >/dev/null; then echo "chezmoi not installed; skipped"; exit 0; fi
if ! command -v jq >/dev/null; then echo "jq not installed; skipped"; exit 0; fi
T_DIR=$(cd -P "$(mktemp -d "${TMPDIR:-/tmp}/wb-mods.XXXXXX")" && pwd)
trap t_cleanup EXIT

H=$T_DIR/h; mkdir -p "$H"; t_render "$H"
M=$H/.claude/workbench-mods
MARKET=$M/.claude-plugin/marketplace.json

echo "the marketplace is deployed and names every mod"
assert "marketplace.json is deployed" test -s "$MARKET"
assert "marketplace.json is valid JSON" jq -e . "$MARKET"
assert_eq "marketplace name" "cli-workbench" "$(jq -r .name "$MARKET" 2>/dev/null)"
assert_eq "the mods listed" "agent-state blocked-notify chezmoi-guard md-open reply-polish" "$(jq -r '.plugins[].name' "$MARKET" 2>/dev/null | sort | tr '\n' ' ' | sed 's/ $//')"

for name in agent-state blocked-notify chezmoi-guard md-open reply-polish; do
  echo "$name"
  source=$(jq -r --arg n "$name" '.plugins[] | select(.name == $n) | .source' "$MARKET" 2>/dev/null)
  dir=$M/${source#./}
  assert_eq "$name: source is a path inside the marketplace" "./$name" "$source"
  assert "$name: plugin.json is valid JSON" jq -e . "$dir/.claude-plugin/plugin.json"
  assert_eq "$name: plugin.json name matches its folder" "$name" "$(jq -r .name "$dir/.claude-plugin/plugin.json" 2>/dev/null)"
  refute "$name: the name does not look like one of Anthropic's own" jq -e '.name | startswith("claude-")' "$dir/.claude-plugin/plugin.json"
  assert "$name: hooks.json is valid JSON" jq -e . "$dir/hooks/hooks.json"
  module=$(jq -r '.modules[0]' "$dir/hooks/hooks.json" 2>/dev/null)
  assert "$name: the hooks module exists" test -f "$dir/hooks/$module"
  assert "$name: it ships tests" test -n "$(find "$dir" -name '*.test.ts' | head -1)"
  refute "$name: nothing imports from outside its folder" grep -rEq "from '(\.\./){2}" "$dir/hooks"
  refute "$name: no generated types are tracked" test -e "$dir/.claude-plugin/types"
done

echo "chezmoi-guard: the line above the prompt is worded in one tested place"
G=$M/chezmoi-guard/hooks
assert "the wording lives in message.ts, with a test" test -f "$G/message.ts" -a -f "$G/message.test.ts"
assert "it has the singular form ('differs')" grep -q "deployed file differs" "$G/message.ts"
refute "register.tsx does not word it again" grep -q "differ from the source" "$G/register.tsx"

echo "agent-state: the state words live in one tested place and the script it calls is deployed"
A=$M/agent-state/hooks
assert "state.ts has a test" test -f "$A/state.ts" -a -f "$A/state.test.ts"
assert "the script the mod calls is deployed" test -x "$H/.tmux/scripts/agent-state.sh"
assert "the mod names that script" grep -q 'tmux/scripts/agent-state.sh' "$A/register.ts"

echo "md-open: opens a file through tmux as an argv, never a shell string, and changes no file"
O=$M/md-open/hooks
assert "the path collection lives in paths.ts, with a test" test -f "$O/paths.ts" -a -f "$O/paths.test.ts"
assert "it opens Neovim read-only in a tmux popup" grep -q "'tmux', 'display-popup', '-E'" "$O/register.tsx"
refute "it builds no shell string" grep -Eq "'sh', '-c'|bash -c" "$O/register.tsx"
refute "it writes no file" grep -Eq '\$\.fs\.(write|remove|rename|mkdir)' "$O/register.tsx"

echo "blocked-notify: polls claude as an argv, sends only a notification, and changes no file"
B=$M/blocked-notify/hooks
assert "the limit wording lives in limit.ts, with a test" test -f "$B/limit.ts" -a -f "$B/limit.test.ts"
assert "it polls claude agents --json" grep -q "'claude', 'agents', '--json'" "$B/register.ts"
refute "it builds no shell string" grep -Eq "'sh', '-c'|bash -c" "$B/register.ts"
refute "it writes no file" grep -Eq '\$\.fs\.(write|remove|rename|mkdir)' "$B/register.ts"
assert "a window polling while another one sends is tested" grep -q "while another one is still sending" "$B/register.test.ts"
assert "an unreadable row keeping what was known is tested" grep -q "no readable state forgets nothing" "$B/register.test.ts"
assert "a notifier that throws is tested" grep -q "a notification that throws gives its session back" "$B/register.test.ts"
assert "each session uses its own store key" grep -q '\$\.store\.keys()' "$B/register.ts"
assert "gone sessions and failed claims delete their key" grep -q '\$\.store\.delete(' "$B/register.ts"
assert "concurrent give-back isolation is tested" grep -q "does not overwrite another session recorded concurrently" "$B/register.test.ts"
assert "failed give-back lease expiry is tested" grep -q "give-back also fails expires and is retried" "$B/register.test.ts"
assert "abandoned pending claim expiry is tested" grep -q "pending claim left behind by a closed window expires" "$B/register.test.ts"
assert "legacy notified key migration is tested" grep -q "legacy notified map is migrated" "$B/register.test.ts"
assert "versioned CAS store conflict handling is tested" grep -q "versioned CAS store rejects a concurrent claim conflict" "$B/register.test.ts"
assert "exact lease expiry boundary is tested" grep -q "pending lease boundary" "$B/register.test.ts"
assert "malformed store entries are tested" grep -q "malformed store entries" "$B/register.test.ts"
assert "overlapping poll guard is tested" grep -q "overlapping timer tick while a poll is in flight is skipped" "$B/register.test.ts"
assert "partial legacy migration failure is tested" grep -q "legacy notified map is kept when seeding a per-session key fails" "$B/register.test.ts"
assert "cleanup skips unexpired pending leases" grep -q "cleanup skips an unexpired pending lease" "$B/register.test.ts"

echo "reply-polish: a wide table is narrowed and wrapped, and becomes a list only when no column fits"
R=$M/reply-polish/hooks
assert "drawTable takes a maximum width and wraps cells (wrapCell)" grep -q 'export const wrapCell' "$R/format.ts"
assert "the wrapping is tested" grep -q "narrows the widest column and wraps its cells" "$R/format.test.ts"
assert "the list fallback is tested" grep -q "gives up on a table whose narrowest columns still do not fit" "$R/format.test.ts"
refute "a wide table no longer goes to a list when it merely exceeds the column" grep -q 'drawn.width <= width' "$R/format.ts"

echo "with Claude Code installed: validate and run each mod's own tests"
if command -v claude >/dev/null && claude plugin test --help >/dev/null 2>&1; then
  assert "the marketplace validates" claude plugin validate "$M"
  for name in agent-state blocked-notify chezmoi-guard md-open reply-polish; do
    assert "$name validates" claude plugin validate "$M/$name"
    assert "$name passes its tests" claude plugin test "$M/$name"
  done
else
  echo "  skip claude plugin validate/test (Claude Code with mods, v2.1.287 or later, not installed)"
fi

t_done
