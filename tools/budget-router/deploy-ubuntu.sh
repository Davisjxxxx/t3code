#!/usr/bin/env bash
# For the matching v0.1.17 Linux release only. Run as the T3 host account.
set -Eeuo pipefail
umask 077
version=0.1.17
migration=164
unit=t3code.service
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
home_dir="$HOME/.t3"
runtime="$home_dir/runtime/versions/$version"
binary="$runtime/t3"
service_env="$home_dir/service.env"
policy="$HOME/.config/t3-budget/server-0.1.17/policy.json"
backup_root="$HOME/.local/state/t3-budget-backups"
endpoint="${T3_HEALTH_URL:-http://127.0.0.1:3773}/.well-known/t3/environment"
helper="$root/tools/budget-router/host-policy.py"
[[ $(id -u) != 0 ]] || { echo "Run as your usual Ubuntu account, without sudo."; exit 1; }
[[ $(uname -s):$(uname -m) == Linux:x86_64 ]] || { echo "This installer targets Linux x86_64."; exit 1; }
for command in git npm python3 curl ss systemctl flock ip; do
  command -v "$command" >/dev/null || { echo "Missing command: $command"; exit 1; }
done
[[ -x "$binary" && -f "$service_env" ]] || { echo "Expected existing T3 0.1.17 install not found."; exit 1; }
mkdir -p "$backup_root"
exec 9>"$backup_root/deploy.lock"
flock -n 9 || { echo "Another T3 budget deployment is running."; exit 1; }

health() {
  curl --noproxy '*' -fsS --connect-timeout 2 --max-time 4 "$1"
}
identity() {
  python3 -c 'import json,sys; e=json.load(sys.stdin); assert e["serverVersion"]=="0.1.17" and e["databaseMigration"]==164, "unexpected T3 version/migration"; print(e["environmentId"])'
}
restore() {
  local saved="$1"
  [[ -f "$saved/t3" && -f "$saved/service.env" ]] || return 1
  systemctl --user stop "$unit" || return 1
  install -m 755 "$saved/t3" "$runtime/.budget-rollback-t3" || return 1
  mv -f "$runtime/.budget-rollback-t3" "$binary" || return 1
  install -m 600 "$saved/service.env" "$home_dir/.budget-rollback-env" || return 1
  mv -f "$home_dir/.budget-rollback-env" "$service_env" || return 1
  systemctl --user start "$unit"
}
if [[ ${1:-} == --rollback ]]; then
  [[ $# == 2 ]] || { echo "Usage: $0 --rollback /absolute/backup/directory"; exit 1; }
  python3 "$helper" check-idle
  restore "$2"
  for _ in {1..30}; do
    if health "$endpoint" | identity; then echo "Rollback service healthy."; exit 0; fi
    sleep 1
  done
  echo "Rollback started; check systemctl --user status $unit"
  exit 1
fi

systemctl --user is-active --quiet "$unit"
old_identity=$(health "$endpoint" | identity)
check_listener() {
  python3 - "$binary" "$1" <<'PYINNER'
import os, re, subprocess, sys
expected, policy = sys.argv[1:]
out = subprocess.check_output(["ss", "-H", "-ltnp", "sport = :3773"], text=True)
pids = set(re.findall(r"pid=(\d+)", out))
if len(pids) != 1:
    raise SystemExit("Cannot identify the unique T3 listener on port 3773.")
pid = pids.pop()
if not os.path.samefile(f"/proc/{pid}/exe", expected):
    raise SystemExit("The port is held by a different executable.")
if policy:
    with open(f"/proc/{pid}/environ", "rb") as stream:
        env = stream.read().split(b"\0")
    if os.fsencode("T3_BUDGET_POLICY=" + policy) not in env:
        raise SystemExit("The server did not inherit the budget policy.")
PYINNER
}
check_listener ""
old_status=$("$binary" status)
[[ "$old_status" == *"Local network"* ]] || { echo "Unable to read existing connectivity."; exit 1; }
lan_endpoint=""
if ip -4 addr show dev wlo1 >/dev/null 2>&1; then
  ip_address=$(ip -o -4 addr show dev wlo1 | awk 'NR==1 {split($4,a,"/");print a[1]}')
  if [[ -n "$ip_address" ]]; then
    candidate="http://$ip_address:3773/.well-known/t3/environment"
    if [[ $(health "$candidate" 2>/dev/null | identity 2>/dev/null || true) == "$old_identity" ]]; then
      lan_endpoint="$candidate"
    fi
  fi
fi

echo "Building a matching release without touching the running service..."
cd "$root"
# The upstream build reads these public client configuration values, not account or provider credentials.
while IFS= read -r line; do
  case "$line" in
    T3CODE_CLERK_PUBLISHABLE_KEY=*|T3CODE_CLERK_JWT_TEMPLATE=*|T3CODE_CLERK_CLI_OAUTH_CLIENT_ID=*|T3CODE_RELAY_URL=*)
      export "$line" ;;
  esac
done < .env.example
export APP_VERSION="$version"
export T3CODE_TELEMETRY_CHANNEL=dev
# Pinned upstream toolchain is confined to npm's cache and this checkout.
npm exec --yes --package=node@26.14.0 --package=pnpm@12.26.0 -- bash -c '
  set -Eeuo pipefail
  test "$(node --version)" = v26.14.0
  test "$(pnpm --version)" = 12.26.0
  # The native release builder imports helpers from @t3tools/scripts, a separate workspace.
  # Install its locked dependencies too, including the typescript-legacy parser alias.
  pnpm install --frozen-lockfile --filter=t3... --filter=@t3tools/monorepo --filter=@t3tools/scripts...
  pnpm exec node apps/server/scripts/cli.ts build-exe --help >/dev/null
  echo "Native release-build imports resolved."
  node --experimental-strip-types --test tools/budget-router/server.test.mjs
  python3 -B tools/budget-router/host-policy.test.py
  pnpm exec node apps/server/scripts/cli.ts build-exe --verbose
'
built="$root/apps/server/dist-exe/t3"
[[ -x "$built" ]] || { echo "Native fork binary was not built."; exit 1; }

# Smoke test using original release assets but a separate, empty home and no inherited provider secrets.
stage=$(mktemp -d "$backup_root/stage.XXXXXXXX")
stage_pid=
cleanup_stage() {
  if [[ -n "$stage_pid" ]]; then
    kill -TERM "$stage_pid" 2>/dev/null || true
    wait "$stage_pid" 2>/dev/null || true
    stage_pid=
  fi
  # Keep logs and staging artifacts for troubleshooting.
}
trap cleanup_stage EXIT
mkdir -p "$stage/runtime" "$stage/home"
install -m 755 "$built" "$stage/runtime/t3"
while IFS= read -r -d '' asset; do
  name=$(basename "$asset")
  [[ "$name" == t3 || "$name" == .install-complete ]] && continue
  ln -s "$asset" "$stage/runtime/$name"
done < <(find "$runtime" -mindepth 1 -maxdepth 1 -print0)
stage_port=$(python3 -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1",0)); print(s.getsockname()[1]); s.close()')
env -i HOME="$stage/home" PATH=/usr/bin:/bin T3CODE_HOME="$stage/home/.t3"   "$stage/runtime/t3" serve --base-dir "$stage/home/.t3" --host 127.0.0.1 --port "$stage_port"   >"$stage/boot.log" 2>&1 &
stage_pid=$!
stage_id=""
for _ in {1..60}; do
  stage_id=$(health "http://127.0.0.1:$stage_port/.well-known/t3/environment" 2>/dev/null | identity 2>/dev/null || true)
  [[ -n "$stage_id" ]] && break
  kill -0 "$stage_pid" 2>/dev/null || break
  sleep 1
done
[[ -n "$stage_id" && "$stage_id" != "$old_identity" ]] || {
  echo "Isolated startup failed. Existing service untouched. Log: $stage/boot.log"; exit 1;
}
cleanup_stage
trap - EXIT

echo "Preparing budget rules from actual saved model selections..."
python3 "$helper" --policy "$policy" init
python3 "$helper" check-idle
check_listener ""
# Re-confirm the live host was not upgraded or replaced during the build.
[[ $(health "$endpoint" | identity) == "$old_identity" ]] || { echo "Live environment changed. No switch."; exit 1; }
saved=$(mktemp -d "$backup_root/rollback.XXXXXXXX")
cp -p "$binary" "$saved/t3"
cp -p "$service_env" "$saved/service.env"
printf '%s\n' "$old_identity" > "$saved/environment-id"
git rev-parse HEAD > "$saved/source-commit"
echo "Rollback backup: $saved"
switched=0
rollback_if_needed() {
  local result=$?
  trap - EXIT
  if (( switched )); then
    echo "Activation did not pass verification. Restoring the previous runtime and settings..."
    if restore "$saved"; then
      echo "Original service restored. Verify Android reconnects."
    else
      echo "Automatic rollback failed. Backup retained at $saved"
    fi
  fi
  exit "$result"
}
trap rollback_if_needed EXIT
switched=1
systemctl --user stop "$unit"
# Never kill a separately running server or overwrite an occupied runtime.
[[ -z $(ss -H -ltn 'sport = :3773') ]] || { echo "Port 3773 still occupied after service stop."; exit 1; }
install -m 755 "$built" "$runtime/.budget-new-t3"
mv -f "$runtime/.budget-new-t3" "$binary"
python3 - "$service_env" "$policy" <<'PY'
import json, os, pathlib, re, sys, tempfile
path, policy = map(pathlib.Path, sys.argv[1:])
text = path.read_text()
text = "\n".join(line for line in text.splitlines() if not re.match(r"^\s*T3_BUDGET_POLICY\s*=", line))
fd, temp = tempfile.mkstemp(dir=path.parent)
with os.fdopen(fd, "w") as f:
    f.write(text + "\nT3_BUDGET_POLICY=" + json.dumps(str(policy)) + "\n")
    f.flush()
    os.fsync(f.fileno())
os.replace(temp, path)
PY
systemctl --user start "$unit"
new_identity=""
for _ in {1..60}; do
  new_identity=$(health "$endpoint" 2>/dev/null | identity 2>/dev/null || true)
  [[ "$new_identity" == "$old_identity" ]] && break
  sleep 1
done
[[ "$new_identity" == "$old_identity" ]]
if [[ -n "$lan_endpoint" ]]; then
  [[ $(health "$lan_endpoint" | identity) == "$old_identity" ]]
fi
check_listener "$policy"
new_status=$("$binary" status)
for field in "T3 Connect" "Local network"; do
  old_line=$(printf '%s\n' "$old_status" | grep -F "$field" | head -n1 || true)
  new_line=$(printf '%s\n' "$new_status" | grep -F "$field" | head -n1 || true)
  [[ "$new_line" == "$old_line" ]] || { echo "Access status changed: $field"; exit 1; }
done
switched=0
trap - EXIT
echo "DEPLOYED: forked T3 0.1.17, environment identity and access settings preserved."
echo "Budget policy: $policy"
echo "Existing paired Android app should reconnect after the brief restart."
printf 'Rollback: bash %q --rollback %q\n' "$root/tools/budget-router/deploy-ubuntu.sh" "$saved"
echo "No billable model turn was launched by this installer."
