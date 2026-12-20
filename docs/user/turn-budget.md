# Budget controls in the server fork

This feature is disabled unless the **forked server process** receives T3_BUDGET_POLICY with an absolute path to a JSON file. The stock T3 binary cannot run these changes. The standalone CLI router has a separate policy and ledger. Do not treat either report as provider billing data.

## Staging

Use a separate T3 home and port, a non-billable test provider and a backup before considering a production rollout. Do not run a second server on the active database. From the source checkout run:

```sh
node --experimental-strip-types --test tools/budget-router/server.test.mjs
vp run check apps/server/src/orchestration-v2/TurnBudget.ts apps/server/src/orchestration-v2/Orchestrator.ts apps/server/src/orchestration-v2/ProviderTurnStartService.ts
vp test run apps/server/src/orchestration-v2
```

Store the policy outside repositories in a private directory writable by the server. Use the actual project ID, provider instance IDs and exact model slugs. An unknown project is blocked and its ID is included in the refusal. Replace every placeholder below. Projects not listed cannot start turns while this policy is enabled.

```json
{
  "projects": {
    "PROJECT_ID": {
      "automatic": true,
      "dailyStarts": 10,
      "dailyPremium": 1,
      "dailyInputBytes": 50000,
      "maxInputBytes": 12000,
      "routes": [
        {"provider":"INSTANCE","model":"SMALL","tier":"economy"},
        {"provider":"INSTANCE","model":"NORMAL","tier":"standard"},
        {"provider":"INSTANCE","model":"LARGE","tier":"premium"}
      ]
    }
  }
}
```

## Behavior

- Eligible web (including the desktop web interface) and mobile user text messages use the first configured economy model for simple tasks such as summarization and the standard model otherwise. The heuristic can misclassify tasks. Provider instances never switch. Options are cleared on model changes. Local and premium selections stay pinned. Register a local route only for a real T3 coding provider that you have verified runs locally.
- With automatic off, prefix a message with [auto] to opt in. With automatic on, [manual] preserves the selected model. Prefixes remain in the prompt. Slash commands, attached files, active steering, schedules and other nonordinary dispatches do not receive automatic model selection. The final admission check applies to all runs through ProviderTurnStartService.
- Premium is blocked by default. To release one attempt add a premiumPermit property inside that project's policy object, e.g. `{"threadId":"THREAD","provider":"INSTANCE","model":"LARGE","nonce":"UNIQUE-ID","expires":"2027-01-01T00:00:00Z"}`. Use a new random nonce and a short future expiry every time. The first matching attempt consumes it, including queued work. This is a host configuration control, not a trusted approval boundary against agents with host file access.
- At 70% of dailyStarts premium is blocked, at 85% only local routes remain. Limits count admissions, including subsequent failures. Each run can reserve three distinct attempts. Duplicate delivery of an attempt reuses its reservation. Input limits count UTF-8 bytes of the current text, not attachments, previous context, tools, generated tokens or hidden provider requests. Local turns only use the per-message and retry limits.
- SQLite state is beside the policy with suffix .sqlite. Keep the path stable. To inspect reservations run `sqlite3 "$T3_BUDGET_POLICY.sqlite" "SELECT day,project,provider,model,tier,count(*),sum(bytes) FROM turns GROUP BY 1,2,3,4,5;"`. Rows contain identifiers and sizes, not prompt bodies. Retention is indefinite. The ledger is independent of the T3 database. Back up both.
- This does not intercept in-session steering, provider-internal retries, billing fallback, background text generation, or agent tools that bypass the turn-start service. It cannot stop a running turn at a token threshold. Missing, invalid or locked state blocks admission. Keep provider-side spend limits in place.

Validate a low-cost and denied premium request on each client and a queued turn before enabling for real work. Remove the environment variable and restart the forked server to turn off enforcement. Local changes to this branch do not deploy to any device.
