# Opt-in T3 budget router

Run from a host terminal, including a terminal opened through T3. Requires Node 24 and a T3 CLI supporting [thread start](../../docs/user/outside-agents.md). No package install. Test with `bash tools/budget-router/test.sh` from this checkout. Tests use a temporary home, fake T3 and mocked HTTP.

## Setup

From the fork checkout, save the absolute path in your current shell and switch to the desired project root.

```bash
router="$(realpath tools/budget-router/route.mjs)"
cd ~/BRAND
node "$router" --init
nano ~/.config/t3-budget/policy.json
```

Init refuses to overwrite an existing policy. Add other absolute project roots to projects by copying the generated limits. Fill only approved routes. Set local.model to the actual llama.cpp model ID. Replace each permitted null entry with an object like `{"provider":"YOUR_PROVIDER_ID","model":"YOUR_MODEL_SLUG"}`. Check the IDs and billing source in the host's provider settings first. Keep premium models exclusively in the premium tier. The router trusts the tier labels you assign. Never put keys in this file. If needed supply T3_LOCAL_KEY via the host environment for local requests.

## Run

```bash
echo 'Explain this error: connection refused' | node "$router"
node "$router" --tier standard < task.txt
node "$router" --report
```

Repeat a preview command with its printed --run argument to dispatch. Premium also needs --premium. The flag confirms a route, not the task contents. Use --tier local, economy, standard or premium to override the keyword suggestion. Unknown tasks suggest standard. Local sends only supplied text to loopback, with a 1024 output token request limit and no file tools. Other tiers start one new T3 thread with a fixed title and wait. Inspect output and verify changes before continuing. No automatic retry, handoff or provider fallback. Supply a concise handoff manually if needed.

## What is enforced

The private SQLite ledger reserves starts per project per UTC day before dispatch. Default budget is ten nonlocal attempts and one premium attempt. At 50% the router warns, 70% blocks premium, 85% allows local only, and 95% keeps metered starts paused. With ten starts, nine attempts trigger the local-only rule. Failed and interrupted attempts count because the provider might already have received them. Check T3 before retrying. Reports show launch status and task bytes, without storing prompt contents in the ledger.

This is an entry point, not a global interception layer. Ordinary app threads, background generation, provider billing, agent tools, follow-up turns and subagents are outside the ledger. No-delegation and verification are instructions to the agent only. One turn may still use substantial tokens. There is no live subscription measurement or hard in-turn spending cap. Check T3 Usage and the provider's billing controls. A local server must be running for local requests. This tool never starts it or changes T3 settings.
