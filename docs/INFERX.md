# Bundled InferX provider

InferX is included in PiKins itself. Every new installation registers it in the shared Pi model runtime; users do not need a global Pi install, a third-party extension, or a hand-maintained model list.

## Connect and refresh

1. Open **Settings & providers → Providers → InferX** and enter an API key. It uses PiKins' existing OS-encrypted credential store, not plaintext `auth.json` or `models.json`.
2. Alternatively, set `INFERX_API_KEY` in the environment that starts PiKins. A stored provider key takes precedence over the environment, as with Pi's standard API-key providers.
3. Models are discovered from `https://model.inferx.net/endpoints/v1/models` using the configured key. They appear in all ordinary bot model pickers and DocFoo's answering picker.
4. Use **Refresh model catalogue** in any model picker, or **General → Custom overrides → Refresh catalogue**, to bypass cache freshness and discover newly available endpoints.

The provider list and model pickers use InferX's official media-kit symbol, bundled locally for offline display and adapted to both Light and Dark. Source attribution is retained beside the asset in `src/renderer/assets/providers/NOTICE.md`.

The catalogue cache lives in app-data `pi/models-store.json`. Startup restores cached choices offline before trying the network. Successful catalogues are considered fresh for 24 hours; startup/login refreshes fetch when its catalogue entries are missing, invalid, or stale. Explicit Refresh forces a fetch. Requests have a 10-second provider deadline within the app's overall refresh deadline. Failures keep existing choices/cache and report a safe error through the existing refresh result UI.

Credentials and arbitrary response fields are never written to the catalogue. Network errors and upstream error bodies are not echoed, and discovery refuses redirects rather than forwarding a credential to another endpoint. Catalogue requests do not make paid completions.

## Why ship a native runtime provider?

A static `models.json` seed would go stale and would not discover new models. A separately installed extension would add onboarding, trust and version-management work for every user. Pi's native `Provider` contract is already supported by the pinned SDK and provides encrypted-key login, transactional catalogue publication, cancellation, availability, streaming and user overrides.

`src/main/providers/inferx.ts` owns discovery and gateway metadata. `src/main/agents/engine.ts` registers it before the initial app catalogue refresh. Completions and tools use Pi's existing OpenAI Chat Completions adapter, rather than a copied streaming implementation. New builds therefore carry adapter improvements automatically, and cached compatibility/reasoning metadata is rebuilt using current code.

The verified gateway settings come from the bundled provider in the sibling **DocFoo_CLI** project:

- `system`, not `developer`, messages;
- `max_tokens`, not `max_completion_tokens`;
- DeepSeek/GLM thinking control via `chat_template_kwargs.thinking`;
- Qwen and explicitly no-thinking endpoints are not advertised as separate-reasoning streams.

Only text input is currently advertised, matching that adapter's verified capabilities. InferX is available for DocFoo answering/indexing, but not as an image-capable document reader. Missing model limits use 128,000 context / 16,384 output tokens, clamped so output does not exceed context; **Custom overrides** can replace these estimates. The listing does not provide pricing, so Pi's zero cost metadata means **unpriced**, not free inference; actual usage follows InferX billing.

## Integrated DocFoo

DocFoo_CLI also registers its own `inferx` discovery provider, which can replace incoming static definitions. PiKins passes its exact resolved InferX model, compatibility settings and effective token limits under a request-local `pikins-inferx` transport alias. The model is still displayed and saved as `inferx/<model-id>` in PiKins.

Only the child process receives the resolved key through `PIKINS_DOCFOO_API_KEY`. Ambient `INFERX_API_KEY` is suppressed for that child, preventing its bundled provider from rediscovering/replacing this request's connection. The temporary model file contains environment references, never secrets, and is deleted after the request. Other native providers retain their original identities and request adapters.

## Validation

`tests/inferx.test.mjs` exercises the real pinned Pi runtime with offline HTTP/stream fixtures: login/disconnection, authenticated discovery, metadata validation/deduplication, TTL/forced refresh, offline restoration, corrupt caches, safe failure fallback, cancellation, persisted token-limit overrides, thinking/request format, and the isolated DocFoo transport. `npm run docfoo-ui-smoke` also checks the distinct, accessible document-library button and collections browsing.
