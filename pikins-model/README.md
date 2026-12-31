# Cosmic Pikins (free)

A stable, no-login model: **PiKins → Cosmic Pikins (free)** (`pikins/cosmic-pikins`).

Uses the same mechanism as `../DocFoo/agent-server`: an **OpenAI-compatible Cloudflare Worker**, with its upstream API key stored only in Cloudflare secrets. No Node service, Containers, paid-plan bindings, or always-on personal computer. Cloudflare runs the deployed Worker independently of your device.

Current upstream: **`inferx/deepseek-v4-flash-0731`**, at `https://model.inferx.net/endpoints/v1`. Its capabilities come from the app's verified InferX adapter and live catalogue. The current adapter advertises text-only input, with a conservative 128,000-token context fallback; the Worker caps output at 8,192 tokens. The Worker itself does **not** run Pi.

**Deployed:** `https://pikins-model.docfoo-work.workers.dev/v1`, in the Cloudflare account `docfoo.work@gmail.com`. The app's `identity.mjs` uses this URL. The Worker uses `UPSTREAM_API_KEY`, provisioned from the local `INFERX_API_KEY` environment variable without displaying or committing it. OpenCode recharge is no longer needed for this configuration. Health, model discovery, and a live streamed reply through Pi's adapter were verified after the switch. `npm run build:release` still rejects invalid/placeholder URLs.

## One-click model selector (Windows)

Double-click **`pikins-model/model-selector.bat`**. It starts a loopback-only web UI at `http://127.0.0.1:8788` and opens your browser. Leave its console open while updating. No live model is changed just by opening the panel.

1. Click the **Configured OpenAI-compatible models** selector and type directly in it to search by provider/name/ID. Choose a result with a click or the arrow keys + Enter; Escape cancels the search without changing your selection. You can also sort by catalogue input + output price (equal weighting). Unknown pricing is explicitly marked, including InferX; it is not assumed to be free.
2. Click **Test & update Worker** and confirm. This makes a small real upstream inference request and consumes some quota. It can fail for insufficient balance, authentication, unavailable models, invalid responses, network timeouts, etc.; the error appears in the page.
3. The panel stages an **inactive** Worker version and matching secret credentials, checks them, then activates that exact version. It does **not** use `wrangler secret put` on the live Worker. Failures before activation leave production unchanged. Activation/public-check failures attempt to restore the previous version; if production cannot be confirmed/restored, the page explicitly warns you to check Cloudflare.
4. On success, `wrangler.toml` is updated locally. The public alias and URL do not change. Refresh the model catalogue in the desktop app to pick up new capabilities.
5. Use **Close panel**, then close the browser tab. Reloading the page during an update reconnects to its progress; it does not start another deployment.

The list includes **configured OpenAI Chat Completions providers** from the installed Pi catalogue plus the app's InferX and Inception adapters. Credentials are resolved from the launch process's environment only—no desktop credential stores, keys entered in the web page, or saved key files. Set `INFERX_API_KEY`, `OPENCODE_API_KEY`, or other provider environment variables **before** launching. After changing Windows environment variables, open a new terminal/Explorer session as needed so the launcher inherits them. Models needing subscription/OAuth or native Responses/Anthropic/Google APIs are excluded. Models requiring endpoint preparation not supported by this gateway are skipped with a warning.

Prerequisites: Node.js **24+**, internet, and an authorized Wrangler/Cloudflare account. The launcher installs missing npm dependencies and builds missing native adapters; it pauses on startup errors. If Cloudflare login expires, run `npx wrangler login` in this folder, approve the browser login, and retry. This does not require a paid Cloudflare feature. Do not run other Worker deployment commands while the panel is switching models.

The server listens only on `127.0.0.1`, validates Host and Origin, requires a per-launch API token, and serves only allowlisted UI assets. Keys remain server-side and are piped to Wrangler, not put in command arguments or written into configs. CLI errors are displayed with credentials redacted. Concurrent updates are blocked in-process and with a project lock. Inactive uploaded versions can remain in Cloudflare after a failed staging operation; they are not serving traffic. Force-closing the console/OS during deployment can interrupt confirmation or rollback—leave it open until a final result.

Alternative launch: `npm run models:ui` in this directory. Optional environment variables: `PIKINS_MODEL_UI_PORT` (default `8788`), `PIKINS_MODEL_UI_NO_BROWSER=1`. Reopening the `.bat` reuses a panel only when its code revision matches. An outdated idle panel is safely restarted through its authenticated shutdown API; a busy one is left running with an instruction to retry after its update finishes. UI assets are captured with their server revision to avoid mixing updated browser code with stale server routes. The UI is one JavaScript entrypoint, so it also works with older panels that only know `/ui.js`. Unrelated port conflicts produce an error. UI tests use only fixture providers/deployments: `npm run ui-smoke`.

## Deploy (free Workers plan)

From this directory:

```sh
npm ci
npx wrangler login
npx wrangler deploy
npm run secret:from-env -- INFERX_API_KEY
```

`secret:from-env` reads the named environment variable (`INFERX_API_KEY` here) from this terminal's environment and pipes it directly into Wrangler as the `UPSTREAM_API_KEY` secret. It does not echo the key, pass it as a command-line argument, or write it to the repository. The same command rotates the secret after changing the environment variable. Alternatively, run `npx wrangler secret put UPSTREAM_API_KEY` and enter a key manually. Never commit it. Deployment initially returns 503 for chat until the secret is provisioned. Use the correct Cloudflare account at login; no account ID is copied from DocFoo.

Then:

1. Check `https://<your-worker>.workers.dev/health` and `/v1/models`.
2. Replace `BASE_URL` in `pikins-model/identity.mjs` with `https://<your-worker>.workers.dev/v1`.
3. Build and test the desktop app from the repository root.

`wrangler deploy --dry-run` validates/bundles without publishing. The initial setup has already been deployed and provisioned; repeat the deployment steps only for updates or a different account.

**Free hosting does not mean unlimited usage or free upstream inference.** Cloudflare's free plan has request/CPU/memory quotas. InferX (or whichever upstream you choose) charges/limits and acceptable-use terms apply separately; verify your account permits offering this public service. Monitor both dashboards. An existing paid Cloudflare account may have different billing behavior.

## Swap the backend

At the repository root, with the root dependencies installed:

```sh
npm run build
node pikins-model/configure.mjs inferx deepseek-v4-flash-0731
```

Replace those arguments with another installed Pi **OpenAI Chat Completions** provider/model. Built-in Pi models use the installed catalogue; InferX uses the app's compiled adapter to discover the exact model using `INFERX_API_KEY`. The helper updates `wrangler.toml`'s endpoint, model, capability metadata, and provider session-header setting. InferX does not receive OpenCode's session header. Review compatibility controls; unsupported native protocols are rejected. Pi/native discovery runs in this operator helper only, not in Cloudflare.

Then deploy from `pikins-model/`, and provision the matching key using `npm run secret:from-env -- INFERX_API_KEY` (or `-- OPENCODE_API_KEY` when switching back to OpenCode). No app update is required when the public URL/alias stays the same. Requests route to the deployed upstream; users can refresh the model catalogue in the app to update capabilities. Cached metadata is retained for offline startup (five-minute freshness).

Alternatively edit these fields directly in **one file**, `wrangler.toml`:

- `UPSTREAM_BASE_URL`, `UPSTREAM_MODEL`
- `MODEL_METADATA`: context/output limits, reasoning, image input, thinking-level mapping, OpenAI compatibility flags
- `UPSTREAM_SESSION_HEADER`: empty for InferX; `x-opencode-session` for OpenCode
- Request/output/rate/concurrency limits

Keep metadata synchronized with the chosen model. `/v1/models` can tighten context/output limits from an exact matching upstream catalogue entry; it never borrows another model's metadata. Configured capabilities remain the fallback if upstream discovery fails. The published output limit is capped at `MAX_OUTPUT_TOKENS`.

Optional secret `UPSTREAM_EXTRA_HEADERS` accepts a JSON object of additional upstream headers. `{uuid}` becomes a new UUID per request. Credentials, cookies, and transport headers cannot be overridden through it. Authorization always comes from `UPSTREAM_API_KEY`. Only the opaque `x-pikins-session` client header is mapped into the configured upstream session header; arbitrary client credentials/headers are never forwarded.

## Development

For local Worker use, create ignored `pikins-model/.dev.vars`:

```dotenv
UPSTREAM_API_KEY=your-key
```

Run `npm run dev` here, then start the desktop app with `PIKINS_MODEL_URL=http://127.0.0.1:8787/v1` in its environment. Only HTTPS or loopback HTTP overrides are accepted. The override is for development, not a substitute for setting the shipped `BASE_URL`.

From the repository root:

```sh
npm run build
npm run test:pikins-model
npm test
```

Tests use fake upstreams/local servers, never your real InferX/OpenCode credentials. They cover the real Pi adapter's reasoning/tool-result replay, Unicode, usage, catalogue caching, DocFoo connections, defaults/migration, token caps, cancellation/timeouts, rate limits, malformed streams and error sanitization.

## Defaults and app integration

Feature modules stay here. Existing app files contain only registration, default/picker hooks, packaging hooks, and updates to affected fixtures.

- Fresh Chief and truly unset ordinary bots use Cosmic/low. Startup migration is committed through the existing profile database path.
- Explicit model selections, defaults, session snapshots and remembered bot-creation choices are preserved—even when unavailable. There is no silent fallback away from an unavailable explicit model.
- First bot-creation selection and subagent setup start with Cosmic/low. Existing subagent settings remain unchanged.
- Unset DocFoo answer selections prefer Cosmic; vision-reader selections prefer it only when it supports images. The current InferX adapter is text-only, so choose a different connected vision model for document reading/OCR. Existing reader selections are preserved but will be marked unavailable if the model no longer supports images. Classifier and transcription settings are deliberately unchanged.
- Provider settings show PiKins as included, without key entry or a misleading Disconnect action.
- App metadata/costs always expose one free model with the stable public name. Cached/remote metadata cannot inject a different URL, credentials, prices, headers or additional models.
- Only `identity.mjs`, `metadata.mjs`, `defaults.mjs` and `client.mjs` are included in the desktop package. The Worker, upstream configuration, local web UI/launcher (`operator/`, `model-selector.bat`), other operator helpers, development secrets and Wrangler dependencies are excluded.

## Safeguards and limitations

Defaults: 60 requests/IP/minute, 4 concurrent/IP, 32 concurrent/isolate, 16 MiB request bodies, 8,192 output tokens and a 120-second request timeout (including response streaming). Output caps count reasoning too when the upstream does. Cloudflare may apply tighter platform limits.

**IP/rate/concurrency counters are in memory, per Worker isolate.** They reset on isolate replacement, are not globally coordinated, and are not a guaranteed spending cap. Only Cloudflare's `CF-Connecting-IP` is used; spoofable forwarded-for headers are ignored. This service is intentionally public. The desktop's placeholder bearer key is not a secret or an authentication mechanism. Hard aggregate budgets require upstream account limits or additional infrastructure, outside this free-plan implementation.

The Worker validates requests, uses manual redirect handling so bearer credentials never follow redirects, streams with cancellation/backpressure, rewrites public model identities, preserves tool/reasoning/usage fields, handles JSON completions returned to streaming requests, and rejects malformed/truncated streams instead of fabricating successful answers. Upstream error bodies and credentials are not logged or relayed. Prompts/tool results/images still travel through Cloudflare and the selected upstream; the gateway intentionally has no prompt storage or request logging.

References: [Workers limits](https://developers.cloudflare.com/workers/platform/limits/) · [Wrangler secrets](https://developers.cloudflare.com/workers/configuration/secrets/)
