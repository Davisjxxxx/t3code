# Budget controls, release-compatible deployment for 0.1.17

This deployment branch backports the server budget checks to upstream v0.1.17 (source commit 7d83e0cad934e53da313b1e4e410695d9706669d, migration 164). It does not include newer database migrations. It is opt-in via the T3_BUDGET_POLICY environment setting. The original standalone CLI router remains separate and is not used by ordinary app chats.

## Ubuntu deployment

Use the host with the existing x86_64 Linux T3 0.1.17 background service. Run without sudo. Allow time and space for a source build; the running service remains up during that build. The existing CLI binary, Node SEA runtime assets, user database, provider credentials, relay account, app and LAN settings are retained. The script installs the pinned toolchain into npm's cache, not the global PATH. It stages a new executable and tests boot in an empty, isolated home. It requires no model API keys.

From this deployment branch checkout:

```sh
bash tools/budget-router/deploy-ubuntu.sh
```

The installer checks version, migration and process ownership, detects active/queued T3 runs and refuses to interrupt them, backs up the original executable and service.env, then switches the executable in the existing runtime and restarts the existing user service. It confirms the environment ID, policy inheritance by the listening process, the previously reachable LAN endpoint, and access status. There is brief downtime during restart. On failed post-switch checks it restores the previous binary/configuration. Use the printed rollback command to undo the update. It never modifies the database schema, firewall, paired devices, credentials or project files. The boot smoke test and budget tests do not launch a user agent turn. Provider-side connectivity and remote phone reconnection still require an end-to-end check.

An upstream update or reinstall can replace the patched executable. Verify the fork remains installed before relying on the controls.

## Policy setup

The bootstrap reads local projection tables read-only and proposes routes from the actual saved project and thread selections. Model names are heuristic cost tiers, not verified prices: obvious Flash/Haiku/Mini/Nano names are economy, Sonnet standard, Opus/Astra/Neon/Pro/High and ambiguous models premium. No model is inferred local or free. A model that is not recognized from saved selections is blocked until explicitly registered. Rerun the initializer to discover more saved selections; explicit tier overrides are preserved.

Defaults apply to each project independently (including new projects). Ten metered starts, one premium admission, 50,000 input bytes/day, 12,000 input bytes/turn. Each run allows three distinct attempts. Set project-specific overrides or change defaults by editing the private config:

```sh
nano ~/.config/t3-budget/server-0.1.17/policy.json
```

A new model can be approved with its exact actual provider instance ID and slug. Verify available models in the existing T3 provider settings, including subscription versus metered API billing. Never label a hosted provider local.

```sh
python3 tools/budget-router/host-policy.py init
python3 tools/budget-router/host-policy.py allow PROVIDER MODEL economy
python3 tools/budget-router/host-policy.py list
python3 tools/budget-router/host-policy.py approve THREAD_ID
```

The last command creates a one-use permit for the current model of the specified existing thread. Permit expiry is 15 minutes; budget limits still apply. The corresponding project policy is explicit. The first matching attempt consumes the permit; do not approve while unrelated work is queued for that same thread. No keys are written. No settings are deleted.

## Runtime behavior and coverage

Ordinary web (including desktop web) and mobile text messages use configured same-provider economy or standard models where an approved alternative exists. Model options are cleared when the model changes. The classifier is intentionally conservative. If no same-provider alternate route is configured the selected model stays subject to its existing tier's limits. Manual prefix [manual] preserves the selected model, and with automatic off, [auto] opts in. Local and premium selections stay pinned. There is no unapproved cross-provider transfer. Prefixes remain in the prompt. Attachments, active steering, guest input, continuations and scheduled tasks skip automatic selection. The separate final admission check still applies to runs through ProviderTurnStartService.

The ledger reserves attempts before normal provider start, including attempts that fail after admission. At 70% premium is blocked and at 85% metered work pauses; local routes remain if explicitly configured. Duplicate starts of the same attempt reuse the reservation. Input bytes are measured for the current text, excluding attachment/context/tool bytes; the daily limit is per project. No exact provider token or dollar limit, and no automatic stop within a running turn, is implemented. Background text generation, provider-side billing fallback, in-session steering, hidden retries and external provider tool activity may bypass this check. The host-local policy is not a sandboxed approval boundary for agents with access to host files. Use T3's local generator for background text and provider-side spend limits separately.

## Verification and ledger

```sh
node --experimental-strip-types --test tools/budget-router/server.test.mjs
python3 -B tools/budget-router/host-policy.test.py
```

The installer also runs these tests and builds a native binary from source before switching. Targeted tests and simulated dispatch hooks are not a substitute for full integration tests. No production deployment or Android test can be confirmed from a GitHub push alone. Inspect the ledger if sqlite3 is available:

```sh
sqlite3 ~/.config/t3-budget/server-0.1.17/policy.json.sqlite \
  'SELECT day,project,provider,model,tier,count(*),sum(bytes) FROM turns GROUP BY 1,2,3,4,5;'
```

SQLite retains identifiers and prompt sizes, not prompt bodies. Its retention is indefinite. Keep the policy path stable, and keep both policy and ledger private. Disable by rolling back with the printed command (or removing just T3_BUDGET_POLICY from service.env and restarting).
