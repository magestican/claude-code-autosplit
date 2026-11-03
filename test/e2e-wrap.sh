#!/bin/sh
# Real end-to-end for `autosplit run` (same terminal): a real interactive Sonnet session in a new
# terminal window, started through the wrapper, must hand off at the (tiny) limit and the chain
# must continue IN THAT SAME WINDOW until done. Nothing global is touched (own AUTOSPLIT_HOME,
# hooks from a --settings file). Usage: sh test/e2e-wrap.sh [model]   (opens a console on Windows, else the first terminal found)
set -e
native() { cygpath "$@" 2>/dev/null || eval "printf %s \"\${$#}\""; } # Git Bash paths on Windows; unchanged elsewhere
MODEL=${1:-claude-sonnet-5}
ROOT=$(cd "$(dirname "$0")/.." && pwd -W 2>/dev/null || pwd)
E2E=$(mktemp -d -p "${E2E_PARENT:-${TMPDIR:-/tmp}}" autosplit-e2e-wrap.XXXXXX)
export AUTOSPLIT_HOME="$E2E/home"
mkdir -p "$AUTOSPLIT_HOME" "$E2E/repo/out"
cat > "$AUTOSPLIT_HOME/config.json" <<EOF
{"softTokens":110000,"minGrowthTokens":20000,"hardTokens":150000,"ceilingTokens":200000,"renudgeTokens":8000,"quietSeconds":5,"maxSessionsPerChain":6,"idleExitMinutes":1,"closeGraceSeconds":15,"wrapGraceSeconds":8,"remoteControl":false,"ownerName":"the tester"}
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
node -e 'let s="";for(let i=0;i<700;i++)s+=`line ${i}: the quick brown fox jumps over the lazy dog, a sentence repeated to make a file of real size.\n`;require("fs").writeFileSync("big.txt",s)'
SET=$(native -m "$E2E/settings.json")
RULE="$ROOT/docs/CLAUDE-RULE.md"
export AUTOSPLIT_NO_TASK=1
export AUTOSPLIT_EXTRA_ARGS="[\"--settings\",\"$SET\",\"--append-system-prompt-file\",\"$RULE\"]"
PROMPT='Goal: produce out/step1.txt ... out/step6.txt, strictly in order (this folder is not a git repo; nothing to commit). For each step i: (a) use the Read tool to read big.txt in full (it is needed context), (b) write out/step<i>.txt containing "done <i>". Do not batch steps.'
printf '%s' "$PROMPT" > "$E2E/prompt.txt"
echo "E2E dir: $E2E"
# The window: cmd start -> node autosplit.js run <claude args> -- <prompt>. The prompt comes from a
# file through a tiny node launcher so no shell has to quote it.
cat > "$E2E/start.js" <<EOF
const { spawn } = require('child_process');
const p = require('fs').readFileSync(String.raw\`$(native -w "$E2E/prompt.txt")\`, 'utf8');
spawn(process.execPath, [String.raw\`$ROOT/autosplit.js\`, 'run', '--settings', String.raw\`$SET\`, '--append-system-prompt-file', String.raw\`$RULE\`, '--permission-mode', 'auto', '--model', '$MODEL', '--', p], { stdio: 'inherit' }).on('exit', (c) => process.exit(c || 0));
EOF
if command -v cmd.exe >/dev/null 2>&1; then
  cmd.exe //d //c start "autosplit e2e-wrap" node "$(native -w "$E2E/start.js")"
else
  # The openers autosplit itself uses. Reaches the first terminal it finds; none found is an error, not a hidden run.
  node -e 'const T=require(process.argv[1]+"/terminals");const k=T.choose({},null);if(!k)throw new Error("no terminal to open");T.open(k,[process.execPath,process.argv[2]],{title:"autosplit e2e-wrap",cwd:process.cwd(),env:process.env});' "$ROOT" "$E2E/start.js"
fi
for i in $(seq 1 180); do
  sleep 10
  node -e 'const fs=require("fs"),p=require("path");const d=p.join(process.env.AUTOSPLIT_HOME,"chains");const c=fs.existsSync(d)?fs.readdirSync(d).map(f=>JSON.parse(fs.readFileSync(p.join(d,f)))):[];process.exit(c.length&&c.every(x=>["done","failed","stuck","capped","stopped","blocked"].includes(x.status))?0:1)' && break
done
echo "--- outputs"; ls out
echo "--- chains"; node "$ROOT/autosplit.js" status
echo "--- logs"; cat "$AUTOSPLIT_HOME/logs/"*.log
