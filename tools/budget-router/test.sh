#!/usr/bin/env bash
set -euo pipefail
router="$(realpath "$(dirname "$0")/route.mjs")"
HOME=$(mktemp -d)
export HOME
trap 'rm -rf "$HOME"' EXIT
cd "$HOME"
export PATH="$HOME:$PATH" NODE_NO_WARNINGS=1
cat > t3 <<'MOCK'
#!/bin/bash
echo "$*" >> "$HOME/calls"
cat >> "$HOME/input"
exit "${RESULT:-0}"
MOCK
chmod +x t3
run() { node "$router" "$@" <<< "${task:-debug issue}"; }
reject() { if run "$@" >result 2>&1; then exit 1; fi; grep -q "$error" result; }
run --init
error="No fallback" reject
policy=.config/t3-budget/policy.json
node -e 'let p=require("./"+process.argv[1]); for(let t of Object.keys(p.routes))p.routes[t]={provider:t==="local"?"llama.cpp":"fake",model:t};require("fs").writeFileSync(process.argv[1],JSON.stringify(p))' "$policy"
task="summarize text" run | grep -q local=
task="format text" run | grep -q economy=
task="architecture" run | grep -q premium=
run | grep -q standard=
cat > mock.mjs <<'MOCK'
import assert from "node:assert/strict";
globalThis.fetch = async (url, options) => {
  assert.equal(url,"http://127.0.0.1:11435/v1/chat/completions");
  assert.equal(options.redirect,"error");
  assert.equal(JSON.parse(options.body).max_tokens,1024);
  return Response.json({choices:[{message:{content:"local result"}}]});
};
MOCK
task="explain this" NODE_OPTIONS="--import=$HOME/mock.mjs" run --run local=llama.cpp/local | grep -q "local result"
test ! -e calls
error="Route changed" reject --run economy=fake/economy
premium=(--tier premium --run premium=fake/premium)
error="Premium approval" reject "${premium[@]}"
run "${premium[@]}" --premium
error="Premium limit" reject "${premium[@]}" --premium
standard=(--run standard=fake/standard)
RESULT=2 error="exit 2" reject "${standard[@]}"
run --report | grep -q needs-input
grep -q -- '--provider fake --model standard' calls
for n in {1..6}; do run "${standard[@]}" >/dev/null; done
run "${standard[@]}" >one 2>&1 & first=$!
run "${standard[@]}" >two 2>&1 & second=$!
wait "$first" || true
wait "$second" || true
test "$(wc -l <calls)" = 9
error="Local only" reject "${standard[@]}"
task="explain this" run | grep -q local=
mkdir other
(cd other; error="Unregistered" reject)
echo "PASS: routing, preview, approvals, quotas, reporting, concurrent reservations and project isolation"
