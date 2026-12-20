# Host-provider setup (stock T3 0.1.17)

Status: configuration helper, not a T3 binary release. Restore and verify the official T3 service before using it. It does not modify service.env, systemd, T3 database, project files, firewall, or the existing Pi config. It makes no model inference requests. It does not install a global router or guarantee spend limits.

## Recovery first

Use the rollback command printed by the budget-router deployment. Verify the same environment ID, localhost and LAN discovery, web UI, mobile reconnection, and one explicitly selected existing non-premium account-backed model turn. If the rollback refuses because runs appear active, inspect those runs and do not force-kill or delete history. Do not reinstall the budget-router binary until end-to-end tests succeed.

## Setup

Run as the normal T3 host user, not root:

```bash
bash tools/host-providers/setup-ubuntu.sh --install-perplexity
```

The Perplexity installation uses the official distribution URL and skips installation when the command already exists. You may omit `--install-perplexity` if it is already installed. A local model discovery call checks the existing llama.cpp listener at `127.0.0.1:11435/v1/models`; no proxy or redirects are allowed. If protected, use the local token, entered without terminal echo. No remote API key is requested. If several Qwen IDs are advertised, use `--model` to choose the exact Qwen4 ID. The helper never sends a generation request. The local context limit is configured at 32k based on Jason's known setup and must be verified if the server settings have changed. The profile is private; its config contains the local server token if supplied. Never share or commit that profile.

### Local agent in T3

Open Settings → Providers → Add provider → Pi, or enable Pi if present. In its instance Environment settings set `PI_CODING_AGENT_DIR` to the path printed by the helper. Prefer a new instance so existing Pi sessions/settings stay unchanged. Refresh the provider and select the exact `local-qwen/<model ID>` model. Start supervised. The Pi settings request the local model by default; model scoping is a UI preference, not a security boundary. Do not trust project-level overrides or auto-select any cloud model. For CLI use, if Pi is on PATH:

```bash
PI_CODING_AGENT_DIR="$HOME/.config/t3-host-providers/pi-local-qwen" pi --provider local-qwen --model '<exact model ID>'
```

Do not claim coding support until a local prompt, tool invocation, and test edit in a disposable repo pass. If Pi doesn't list the model, stop and inspect the agent version/config rather than changing the T3 binary.

### Perplexity

Run `perplexity` in your Ubuntu terminal or a T3 project terminal. Sign in using `/login` in the official CLI if needed. Select eligible models with `/model`, lighter effort with `/effort`, check credits with `/usage`, and prefer Perplexity Cloud as the execution device for research not requiring local files. CLI sessions synchronize to Perplexity's own web interface. Review account/credit settings in the web app and disable paid credit replenishment if available. `pplx` and the separately billed Perplexity API are intentionally excluded. CLI Computer credits are finite even when included in a subscription. No headless turns are invoked by this helper.

The T3 chat model picker requires a native or ACP-compatible provider. Perplexity CLI native ACP support and its exact installed machine-readable event schema have not been demonstrated. Next capture `perplexity computer exec --help` and verify model selection, account-only auth, error handling, credit and approval controls before building a standalone ACP adapter. No claim of picker integration yet.

## Routing intent (not automatically enforced by this helper)

- Local Qwen4 first for routine work; qualify it with actual coding/review tasks and latency measurements.
- Exact Flash variant: disabled from automatic selection until the model ID and subscription/API billing path are confirmed. Do not silently substitute generic Flash.
- Perplexity: explicit research and review using existing account credits, no separate API.
- Existing subscription-backed cloud agents: select manually by task complexity; no premium fanout or background runs by default.
- DeepSeek V4 Pro API: manual emergency backup only. No automatic fallback or retry.
- Stock T3 has no custom budget-router enforcement after rollback. The next router must use provider/billing-instance identity, explicit premium permission and tested end-to-end dispatch, rather than relying on model names alone.

References: https://t3.codes/docs/providers-acp ; https://docs.pi.dev/latest/models ; https://docs.pi.dev/latest/configuration ; https://www.perplexity.ai/help-center/en/articles/2026121102-use-computer-from-your-terminal-with-the-perplexity-cli ; https://www.perplexity.ai/help-center/en/articles/2026121106-perplexity-cli-credits-billing-and-plans
