# Compaction-triggered memory

This document describes the **curated** preferences/facts feature, which remains unchanged. Independently, every successful compaction now retains its full Markdown summary in SQLite for bot-scoped list/search/read tools, without additional model calls. See [searchable snapshots](SUMMARY-MEMORY.md). The curated-learning toggle does not disable snapshot retention.

**Learn crucial memory during compaction** is enabled by default for new bots and existing bots without a saved setting. It remains bot-scoped and can be disabled in Create a bot or Customize; explicit opt-outs survive restart. While enabled, automatic memory maintenance is authorized; individual changes do **not** create approval cards. The existing `propose_memory` tool's separate approval flow is unchanged.

After a successful manual, threshold, or overflow compaction:

1. At the settled execution boundary, original tagged human input since the previous capture is copied into a durable per-bot outbox, before the archive can delete the raw session. Recent retained messages are included. Compaction summaries are never extraction evidence.
2. A background, tool-free call to the selected chat model (at most two memory requests concurrently across bots) extracts targeted JSON patches. It does not create an agent, invoke tools, continue a chat, or substitute a model. This adds API/token costs, included in cumulative Price but not context utilization.
3. Schema, source IDs, exact supporting quotes and conservative content guards are checked. Only additions, specific replacements, explicit forget requests and capacity eviction can change memory; unrelated entries are not rewritten. Empty results leave memory unchanged.
4. Memory and outbox completion commit together. The prompt is refreshed at a safe boundary without interrupting a running turn or overflow retry. Role/personality is never modified or summarized.

## What qualifies

Explicit lasting preferences and reusable user corrections have priority. Rebukes become specific behavioral guidance, not emotional profiles. Other facts require an explicit remember request or recurring directly supported usefulness across future tasks. Task/project identities, progress, paths, deadlines, errors, temporary instructions and results do not belong in memory. Personally sensitive facts require an explicit remember request; credentials and payment secrets are excluded regardless. Memory never grants permissions or overrides safety rules.

The budget is **100 entries of up to 500 characters**. Duplicate/superseded entries are replaced first; capacity eviction drops ordinary facts before preferences, then the weakest-supported/oldest preferences. Supporting-message IDs, categories and timestamps inform retention. Existing unclassified manually saved memory receives conservative preference priority until supported updates classify it.

## Recovery and controls

Extraction failures leave existing memory and pending evidence intact, report a warning, and retry after a one-minute backoff or restart. Batches run in order, with duplicate prevention and safeguards against older evidence reversing newer preferences. Pending evidence is bounded to 512,000 characters; if it cannot be persisted safely, raw archive cleanup is deferred rather than silently losing evidence. Compaction and conversation results are not held waiting for the model request.

Disabling learning stops future updates and invalidates pending responses without deleting already saved memory. Editing the memory list is authoritative and invalidates older pending extraction; deleting an entry cannot resurrect it from that outbox. Rewinding a query discards its uncommitted evidence, but does not roll back already saved memory. Customize exposes pending/error status and the last 20 change batches. State, provenance, usage and pending evidence survive SQLite restart and validated backups; treat backups as containing private user information.

Human-origin provenance is recorded by this version of PiKins before skill expansion and attachment/delivery envelopes. Untagged legacy messages are not auto-inferred because their origin cannot reliably distinguish people from routine or app-generated prompts. Tools, documents, routines and teammate messages cannot establish user preferences. Assistant text is bounded context only, never source evidence. Secret redaction and semantic extraction are conservative but model-based extraction is not a guarantee of perfect classification; inspect the editable memory and change log when needed.

Tests: `tests/compaction-memory.test.mjs`, `tests/compaction-engine.test.mjs`, `tests/system-prompt.test.mjs`, and `tests/session-usage.test.mjs`.
