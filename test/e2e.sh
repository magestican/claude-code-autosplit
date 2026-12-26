#!/bin/sh
# Real end-to-end: real claude sessions, the real hook, the real conductor, tiny thresholds,
# a throwaway git repo. Nothing global is touched (hooks come from a --settings file).
# Your own settings, plugins and hooks stay out (--setting-sources). Your ~/.claude/CLAUDE.md does not when the test folder lies
# below your home folder: Claude Code reads it there as a parent folder's file. Point E2E_PARENT at a folder outside it.
# Usage: sh test/e2e.sh [model]   -> prints the chain at the end
set -e
native() { cygpath "$@" 2>/dev/null || eval "printf %s \"\${$#}\""; } # Git Bash paths on Windows; unchanged elsewhere
# Started from inside a Claude Code session, the test must not look like a part of it. Login and provider variables stay.
for v in $(env | cut -d= -f1 | grep -E '^(CLAUDECODE$|CLAUDE_CODE_(SESSION|ENTRYPOINT|REMOTE|CHILD)|AUTOSPLIT_)'); do unset "$v"; done
MODEL=${1:-claude-sonnet-5}
ROOT=$(cd "$(dirname "$0")/.." && pwd -W 2>/dev/null || pwd)
# Visible sessions stop at the folder-trust dialog in an untrusted folder (then fall back to headless
# after startTimeoutSeconds); E2E_PARENT=<a trusted folder> tests the visible path itself.
E2E=$(mktemp -d -p "${E2E_PARENT:-${TMPDIR:-/tmp}}" autosplit-e2e.XXXXXX)
export AUTOSPLIT_HOME="$E2E/home"
mkdir -p "$AUTOSPLIT_HOME" "$E2E/repo/out"
cat > "$AUTOSPLIT_HOME/config.json" <<EOF
{"softTokens":110000,"minGrowthTokens":20000,"hardTokens":150000,"ceilingTokens":200000,"renudgeTokens":8000,"quietSeconds":5,"maxSessionsPerChain":6,"idleExitMinutes":1,"closeGraceSeconds":20}
EOF
HOOK="node \\\"$ROOT/hook.js\\\""
cat > "$E2E/settings.json" <<EOF
{"hooks":{
 "PreToolUse":[{"matcher":"*","hooks":[{"type":"command","command":"$HOOK","timeout":10}]}],
 "PostToolUse":[{"matcher":"*","hooks":[{"type":"command","command":"$HOOK","timeout":10}]}],
 "Stop":[{"hooks":[{"type":"command","command":"$HOOK","timeout":15}]}],
 "UserPromptSubmit":[{"hooks":[{"type":"command","command":"$HOOK","timeout":10}]}],
 "SessionStart":[{"hooks":[{"type":"command","command":"$HOOK","timeout":10}]}]}}
EOF
cd "$E2E/repo"
# E2E_NO_GIT=1: a plain folder, covered by a trusted parent (E2E_PARENT). A NEW git repo is never
# trusted, so a visible chain there is (correctly) blocked until the owner accepts the folder.
[ -n "$E2E_NO_GIT" ] || { git init -q && git config user.email e2e@local && git config user.name e2e; }
node -e 'let s="";for(let i=0;i<700;i++)s+=`line ${i}: the quick brown fox jumps over the lazy dog, a sentence repeated to make a file of real size.\n`;require("fs").writeFileSync("big.txt",s)'
[ -n "$E2E_NO_GIT" ] || { git add big.txt && git commit -qm init; }
export AUTOSPLIT_NO_TASK=1
# The rule text goes in as it will after install.js puts it in the global CLAUDE.md.
RULE="$ROOT/docs/CLAUDE-RULE.md"
export AUTOSPLIT_EXTRA_ARGS="[\"--setting-sources\",\"project,local\",\"--settings\",\"$(native -m "$E2E/settings.json")\",\"--append-system-prompt-file\",\"$RULE\"]"
echo "E2E dir: $E2E"
PROMPT='Goal: produce out/step1.txt ... out/step6.txt, each committed separately. Do the steps strictly in order. For each step i: (a) use the Read tool to read big.txt in full (it is needed context), (b) write out/step<i>.txt containing "done <i>", (c) run: git add out/step<i>.txt && git commit -qm "step <i>". Do not batch steps.'
[ -z "$E2E_NO_GIT" ] || PROMPT='Goal: produce out/step1.txt ... out/step6.txt, strictly in order (this folder is not a git repo; there is nothing to commit). For each step i: (a) use the Read tool to read big.txt in full (it is needed context), (b) write out/step<i>.txt containing "done <i>". Do not batch steps.'
echo "$PROMPT" | claude -p --setting-sources project,local --settings "$(native -w "$E2E/settings.json")" --append-system-prompt-file "$RULE" --permission-mode auto --permission-prompts none --model "$MODEL" --output-format json > "$E2E/origin.out.json" 2> "$E2E/origin.err.txt" || true
echo "origin session finished"
# wait for the conductor to finish the chain (it exits idle)
for i in $(seq 1 180); do
  sleep 10
  [ -f "$AUTOSPLIT_HOME/conductor.lock" ] || break   # the Stop hook starts it before the origin exits; gone = finished or never needed
done
echo "--- outputs"; ls out; [ -n "$E2E_NO_GIT" ] || git log --oneline
echo "--- chains"; node "$ROOT/autosplit.js" status
echo "--- logs"; cat "$AUTOSPLIT_HOME/logs/"*.log
