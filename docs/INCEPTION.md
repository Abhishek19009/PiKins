# Inception

PiKins bundles Inception directly in its shared Pi runtime. No extension, global Pi configuration, SDK upgrade, or manual `models.json` provider definition is required.

## Connect

Set **`INCEPTION_API_KEY`** in the environment of the process starting PiKins, then restart the app. An inherited Windows User environment variable works like other provider keys; a running app does not automatically acquire environment changes made afterward.

Alternatively, open **Settings & providers → Providers → Inception → Add key**. Entered keys use the existing OS-encrypted provider credential store. A stored key takes precedence over the environment key. Disconnect removes stored credentials; it does not unset `INCEPTION_API_KEY`, so an environment-configured provider remains connected.

The provider uses `https://api.inceptionlabs.ai/v1` and Pi's existing OpenAI Chat Completions transport for streaming, tool calls, tool-result replay, cancellation and usage accounting. Mercury 2.5 is bundled with the documented 260,000-token context window and 65,536-token maximum output so environment-configured installations can select it without waiting for network discovery.

## Refresh

Use **Refresh model catalogue** beside any model-picker search, or **General → Custom overrides → Refresh catalogue**. Both force a fresh authenticated `GET https://api.inceptionlabs.ai/v1/chat/completions/models`, bypassing the normal 24-hour cache interval.

- Only chat-compatible models are offered. Decision-only Mercury Decide and FIM/edit-only models are not bot chat choices.
- Successful listings replace the previous catalogue, including removed models. Limits, input capabilities and pricing use returned metadata; API per-token prices are converted to Pi's per-million-token cost metadata.
- Saved catalogues restore offline. Cached endpoints, headers and compatibility settings cannot override the current app adapter.
- Failed, malformed, oversized, empty or timed-out responses retain existing cached/bundled models and report a safe error. Failure never marks the catalogue fresh or caches an upstream error body.
- Discovery has a 10-second provider deadline, honors refresh cancellation, and refuses redirects so authorization is not forwarded to another endpoint.
- Per-model token overrides survive refresh and restart; Reset restores catalogue defaults. Unknown model limits use conservative estimates until discovery supplies metadata or the user overrides them. Missing pricing means unpriced, not free inference.

A successful listing is authoritative: the bundled Mercury 2.5 fallback is not re-added if the service removes it. A saved unavailable model is never silently replaced by another model.

## Reasoning and requests

For Mercury 2.5 and Mercury 2, **Off** sends `reasoning_effort: "instant"`; **Low / Medium / High** send their corresponding efforts. Omitting the field would request the provider's default Medium effort, so Off is explicitly mapped. `instant` is Inception's lowest-latency effort, not a promise of zero internal reasoning. Mercury Voice, if available to the account, offers Low/Medium/High rather than an unsupported Off/instant setting.

Requests use `max_completion_tokens`, system messages rather than the unsupported developer role, and streaming usage statistics. OpenAI-only persistence and cache-retention fields are not sent. The same effective limits and compatibility settings are passed to integrated DocFoo connections; text-only models are not offered as document-image readers.

## Implementation and verification

- `src/main/providers/inception.ts`: native provider, auth, validated catalogue discovery/cache and compatibility metadata.
- `src/main/agents/engine.ts`: registration before offline startup refresh.
- `src/renderer/assets/providers/inception.svg`: local LobeHub mark; source pin and SHA-256 are in `SOURCES.json`, covered by the adjacent MIT notice.
- `tests/inception.test.mjs`: real pinned Pi runtime with offline auth, catalogue/cache/failure/cancellation, overrides, wire-format, streaming/tools and DocFoo fixtures. Tests never use the developer's actual key.
- `src/main/smoke/ui-inception-smoke.ts`: feature UI coverage for environment-backed Connected status, local logo/search, forced refresh through General and model pickers, preserved selection, and failure retention. No paid completion is performed.

Official references: [Quick Start](https://docs.inceptionlabs.ai/get-started), [Models](https://docs.inceptionlabs.ai/get-started/models), [List chat models](https://docs.inceptionlabs.ai/api-reference/models/list-chat-models), [Chat completions](https://docs.inceptionlabs.ai/api-reference/chat/create-a-chat-completion), and [Reasoning efforts](https://docs.inceptionlabs.ai/capabilities/reasoning-efforts).
