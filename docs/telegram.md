# Telegram: your PiKins team on your phone

An optional **private owner-only** interface using Telegram’s HTTPS Bot API and long polling. No public endpoint, tunnel, hosted relay, Telegram account login or paid integration service is needed. PiKins must remain running, online and awake; closing the window keeps it in the [system tray](TRAY.md).

## Pair once

1. Open Telegram’s verified **@BotFather**, send `/newbot`, and choose a name and username ending in `bot`. Use a dedicated bot, not a token used by another app.
2. Open **PiKins → Settings & providers → General → Telegram** and paste the BotFather token. Never enter your Telegram password, phone number or login code.
3. Choose **Connect & pair**, scan the QR with your phone’s camera, open Telegram and tap **Start**. You can also open the link on this computer.
4. Confirm your own displayed Telegram account in PiKins. Codes expire after five minutes, are single-use, and never contain the token.

One token and one pairing serve **Chief, DocFoo and all ordinary bots**. Existing PiKins Chief connections continue working without re-pairing. Saving a BotFather token or confirming a new pairing always starts with Chief. Pause/Resume, ordinary reconnects and app restarts retain the bot chosen with `/bot`.

Only the paired numeric user ID in its private chat is authorized. Groups, channels, other users, bots and edited messages cannot invoke agents or answer decisions. **Telegram bot chats are not end-to-end encrypted.** Paired conversation text and supported files go through Telegram and, for requests, the configured model provider.

## Choose a bot in Telegram

- **`/bot`** opens an inline picker with all current bots, paginated for larger teams.
- **`/bot chief`**, **`/bot docfoo`**, or **`/bot @handle`** switches directly. Names also work when unambiguous.
- Bot switching lives in Telegram; there is no desktop bot dropdown. The desktop connection card only shows the active bot. A Telegram switch also opens that bot’s desktop conversation. Merely browsing another desktop bot does not silently change what gets shared.
- Switching does not create another session, transfer permissions or erase earlier messages in the single Telegram chat. Mirrored desktop/history messages are labelled with their bot and “You” where appropriate.
- Finish or stop the current Telegram request and its detached tasks before switching. Independent desktop work is never cancelled by switching or `/stop`.
- Deleted/unavailable bot IDs cannot silently fall back to Chief; choose another existing bot.

## Conversation synchronization

Telegram requests use the selected bot’s **existing persistent desktop conversation**. New desktop user messages, completed visible replies and supported shared attachments are pushed to Telegram for that selected bot. Telegram-started replies retain their existing coalesced live editing/formatting; their own inputs and answers are not echoed back as duplicate history.

Ordinary bots receive a separate **App event** initially and only when the request’s delivery source changes. Telegram events request basic Markdown and actual file/image attachments rather than local links; PiKins app events restore normal Markdown and end Telegram restrictions. Each applies until the next delivery event. The app shows a compact **Delivery** disclosure containing the exact event; your message text is unchanged. Source follows the queued task, including delegated results—not connection status, window focus or history sync. The active boundary survives restart, branching and compaction without duplicate events. No device/phone claim is supplied. DocFoo’s direct query path remains unchanged.

Pairing, `/start`, switching bots and **`/sync`** populate the bot’s **recent visible desktop conversation window**. Manual history refresh lives in Telegram only: `/sync` sends recent desktop history to Telegram. There is no desktop “Sync recent chat” button, and this operation does not refresh/import the desktop conversation or rerun the bot. Ordinary bots use the same bounded display projection as the app (up to 96 SDK entries); DocFoo uses its latest 96 display messages. This is not a full archive export. Hidden reasoning, raw tool logs, subagent internals and permission details from desktop work are not uploaded as history.

**Telegram does not notify a bot when you simply open/read its chat.** Continuous sync keeps the chat populated even when Telegram is closed; `/start` or `/sync` explicitly refreshes it on reopening. Previously synchronized messages/files are deduplicated across live delivery, history refresh and restarts. This is an append-only conversation mirror, not a destructive replication of desktop Undo, edits, clear-history or old Telegram message deletions.

New outgoing desktop messages while paired but paused/offline are queued in an **OS-encrypted, machine-local outbox**. Resume/reconnect delivers unattempted parts in order without rerunning a model/tool. Delivery failures appear in Telegram settings. Pending file references still require authorized current-chat assets when delivered; clearing/deleting their source can make them unavailable.

The standard Bot API cannot guarantee exactly-once delivery after an ambiguous HTTP failure or crash. The outbox saves per-part progress before sending: a possibly delivered part is not automatically repeated, while unattempted tails stay queued. Explicit rate-limit refusals are safe to retry. Check the desktop history if a delivery is reported uncertain.

## DocFoo, attachments and tools

With DocFoo selected, ordinary text queries its selected indexed collection directly: no magic words, no Chief turn, and no agent loop. **Bot selection is the only routing control.** The former `dfq` trigger has been removed; that word remains ordinary message text for whichever bot you selected. Empty DocFoo queries return guidance rather than falling back to Chief.

DocFoo uses its desktop answering model/history. Incoming attachments are ignored without downloading or scanning; import/index documents on the desktop. Its formatted answer can stream, and embedded diagrams arrive as photos in answer order. Only figures recorded in that exact query’s evidence are read, never arbitrary local paths or remote Markdown images. Duplicate/nonembedded figures are not uploaded; incompatible photos fall back to the original image file when Telegram explicitly refuses them.

Other bots accept photos and PDF/DOCX/PPTX/XLSX/text/code files with instructions in a caption. Incoming limits are **20 MB/document, 10 MB/image, 1 MB/text file, 8 images, 16 attachments and 64 MB total/task**. No voice, video, stickers, executable binaries or legacy Office files. Generated files use actual attachments, not unusable local/localhost links.

Chief acknowledges detached work promptly and sends later summaries, permitted shared attachments, questions and approvals to the original Telegram request. Ordinary teammates use their normal tools and queues, not Chief’s special coordinator role.

**Desktop-started questions and approvals stay on the desktop.** Telegram-started work retains exact-root, owner-only **Allow once / Deny** and clarification controls. Either existing desktop controls or Telegram can resolve those requests once. Telegram does not create broad/remembered grants; consent, denials, workspace boundaries and request-scoped cancellation remain authoritative.

Answers support Telegram-native Markdown entities: emphasis, safe web links, lists, quotes and code. Tables become readable monospaced text; TeX remains text rather than rendered equations. Local/unsafe links and arbitrary Markdown image URLs are not fetched. Native typing/upload actions are best-effort and pause while waiting for decisions; they never create progress/completion spam.

## Commands and lifecycle

- `/bot`: choose a bot; `/bot @handle`: switch directly.
- `/sync`: refresh recent visible history without deliberately duplicating delivered messages.
- `/status`: current request and detached task IDs.
- `/stop`: cancel only the current Telegram foreground request/attachment intake.
- `/stop TASK_ID`: cancel a detached task belonging to this Telegram conversation.
- `/help`: usage and safety guidance.

Only one foreground Telegram request runs at a time. New requests queue behind that recipient’s existing desktop work. Updates older than ten minutes are not executed after reconnect; resend intentionally if still needed. Ingress cursors commit before dispatch, so a crash does not replay a tool-bearing request.

**Pause** stops ingress and Telegram-started work but retains pairing and captures outgoing desktop messages for later delivery. **Disconnect** confirms in the app, stops Telegram work and removes credentials, pairing, selection and sync metadata; it does not delete the Telegram bot. Revoke its token in BotFather if necessary.

## Storage and verification

- `userData/telegram/connection.dpapi`: encrypted token, owner, update cursor and selected recipient; legacy files without a selection default to Chief.
- `userData/telegram/sync.dpapi`: encrypted pending delivery parts, cursors and bounded deduplication metadata, bound to that Telegram bot/owner identity.
- Neither file has a plaintext fallback or enters profile/cloud backups. Tokens never cross renderer IPC or enter the QR. Existing profile/app IDs and serialized chat formats remain unchanged by the PiKins rename.

Run `npm test`, `npm run telegram-ui-smoke` and `npm run startup-smoke`. Local tests cover routing, selection, owner checks, queue persistence/encryption/identity isolation, live/history deduplication, supported files, confined DocFoo figures, cancellation and existing interactive controls. Electron smoke checks real settings/QR/OS encryption, Engine queues, desktop-to-Telegram messages, selection from Telegram, DocFoo without a trigger, and streaming/delegation.

A **real-device acceptance check still requires your token and configured models**: pair, switch with `/bot`, converse from both devices, refresh with `/sync`, pause/resume queued desktop messages, send captioned files, query DocFoo with diagrams, test approvals and Stop, and confirm unrelated users/groups are rejected. Never print the token in logs.
