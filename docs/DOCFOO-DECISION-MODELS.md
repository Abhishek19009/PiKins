# DocFoo decision-model settings

Settings & providers → **General → DocFoo decision model** selects the OpenRouter decision model used for document concept routing. It is independent of DocFoo's generative answering/reading models and of searchable bot summary memory.

- Existing/new profiles initially save `typesafe/jev-1.13` (Jev). Changing the selection never falls back to a different decision model.
- The dropdown fetches `https://openrouter.ai/api/v1/models?output_modalities=decisions`, including aliases and every advertised `decisions` model, not just Pi's chat-model catalogue. Refresh updates the list. A bounded, non-secret local cache supports offline reopening; refresh failures retain the previous list and selection.
- OpenRouter credentials come from Pi's resolved provider connection (or the existing environment-key resolver); they never enter the renderer, SQLite settings, argument list or catalogue cache. Child-process credentials are request-local environment values and are included in output redaction.
- Selection applies to new DocFoo chat, teammate and study queries. Admitted/queued queries capture the model ID; changing settings cannot reroute them. All use the user-selected graph, unchanged.
- Missing credentials or decision-routing failure uses DocFoo's existing retrieval fallback. A failed selected model is not silently replaced with Jev. The generative writer may still be used by DocFoo's existing fallback pipeline.

## CLI contract

The sibling `../DocFoo_CLI` adds request-local flags:

```text
kg --query=... --decision-provider=openrouter --decision-model=typesafe/jev-1.13
kg --query=... --decision-provider=openrouter --decision-model=nace-ai/drex-v2 --no-decision-routing
```

The disable flag is sent when the OpenRouter connection is unavailable. Model/provider overrides clear workspace API-key overrides for that request, using provider environment auth instead; workspace `kg-settings.json` is never rewritten by these flags. Standalone CLI settings/defaults without flags remain backward-compatible. The `/systemone` protocol accepts the selected decision-model ID rather than requiring Jev.

`kg --status --json` advertises **`kg.decision-model/1`**. PiKins checks it before document queries. Older installed releases show an update-needed notice and querying is disabled rather than ignoring the selection; scanning/indexing remain available. This source change requires a rebuilt/released compatible DocFoo CLI pair—it does not modify already published binaries or install a development build into the user's library.

Tests use offline catalogues, a fake CLI executor, and upstream fake-sidecar fixtures. These do not verify live model/provider accuracy or billing.
