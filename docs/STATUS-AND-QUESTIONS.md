# Status cues, sketch themes and cancelled questions

## Status and appearance

The neutral default status is **Responding**; streaming text uses **Writing a
reply**. Real operation descriptions are retained. Elapsed time is available on
hover, not presented as invented progress or a promise that work will complete.
A quiet pill contains stable text and separate decorative, gently fading dots.
The pixel avatar remains visible while responding and writing, with small
whole-pixel gestures and blinking rather than blurred subpixel drift.
Animations off and the system reduced-motion preference disable all effects.

General → Appearance offers **Dark**, **Light**, **Excalidraw light**, and
**Excalidraw dark**. The sketch variants inherit their original counterpart's
canvas, surface and text shades (no pure-white UI). They add irregular rounded
pen contours, lightly tinted cards, faint texture and locally bundled **Patrick
Hand** upright hand-print lettering (not connected cursive). Code remains
monospace; unsupported font glyphs fall back to Inter/system fonts. Border-only
SVGs use fixed-size nine-slice corners with gently uneven edges. They resize with
boxes without warping text, changing hit targets, adding DOM nodes, running
observers, or animating. Pointer-transparent CSS border layers keep outlines
visible above opaque card footers/images; native inputs retain border images.
Native keyboard focus remains visible. User messages use a soft peach-orange
surface in Light and muted warm brown in Dark, with a warm pen outline. Exactly
one roughly 1 px contour is painted per box (never an SVG border plus a second
pen layer). No runtime font downloads, decorative plants, or changes
to embedded websites are involved. Font licenses/notices are bundled with the
assets and listed in `THIRD_PARTY_NOTICES.txt`.

Only the Excalidraw variants add three small, muted-orange whisker rays to the
left of assistant reply bubbles. They are static, pointer-transparent CSS
sprites, with a reserved left gutter so narrow views do not clip them. User
messages, teammate/task cards, question/approval forms and Send/Stop controls
stay undecorated. No leaves or flowers are included, and no DOM nodes, timers
or observers are added for the sprites.

## Reading controls

The chat font slider covers **14–40 px**. **Ctrl + mouse wheel** adjusts it by
1 px per wheel step anywhere in the app's own UI (up enlarges, down shrinks).
The browser comment sidebar instead uses fixed **18 px** comments/editor/replies
and **16 px** supporting labels and inline approval/Q&A controls, independent of
chat sizing and Ctrl+wheel. It reflows and scrolls without resizing previewed HTML.
While a DocFoo source/Markdown document is open, the same gesture adjusts that
viewer's independent text slider, including study-popup text, without changing
figure sizes. Normal scrolling and isolated embedded websites are unchanged.

**C** toggles the teammate sidebar; **S** toggles the bot's space. These keys work
while reading or focusing ordinary buttons, not while editing text, using a
slider/selection control, or inside dialogs, menus or the expanded browser.
Modified keys, held-key repeats and IME composition never toggle panels.

Inside a DocFoo Markdown/source viewer, **O** toggles the document outline and
**F** toggles document window-fill with those same typing/modifier/repeat guards.
Annotation popups, information disclosures, menus and confirmations block both;
C/S still cannot toggle the app behind the viewer. Window-fill is not OS
fullscreen. Closing an outline containing keyboard focus returns focus to its toggle.

The document viewer uses two compact rows: title/Collections navigation plus
outline, text/figure sliders and window controls; then **Query graph**,
Comments, Notes, Send/Stop and a compact **ⓘ** icon beside Send comments. The icon
has an accessible name and tooltip. Long titles ellipsize with the full path
available on hover and to assistive technology; narrow windows wrap controls
instead of hiding them. Idle graph/concurrency guidance and annotation instructions
live in its keyboard-accessible information disclosure. Live progress,
missing/unavailable graph warnings and errors remain visible without opening it.
Escape closes the information disclosure alone.

Collections browses local folders asynchronously without launching DocFoo's CLI,
checking graphs, reading document contents, making model calls or waiting behind
queued work. Hidden/cache/crop files and linked entries are excluded; traversal
has entry/depth limits. Graph operations still use the CLI's inventory. Refresh
rereads local folders, including changes made in Explorer. Closing a document
opened through Collections (X, Escape or backdrop) returns immediately to the saved
listing, expanded folders, scroll position and focused file; it does not reload
inventory. Unsaved-note guards still apply. Citation-opened sources retain normal
close behavior, and closing Collections itself returns to the app.

Settings → General → Appearance → **Chat width** defaults to **Adaptive**: the
reading column grows with larger text and reflows as sidebars close. **Full
width** uses the available width with small gutters even at small font sizes.
This preference is saved across bots and app restarts; short messages still
size naturally rather than stretching to fill a row.

## Question cancellation

An explicit human Q&A cancellation is terminal for its owning task, just like
permission denial. The Q&A manager removes its waiter and abort listener before
calling the owning-task cancellation hook, then resolves a cancelled batch with
no answers. This ordering prevents reentrant/double cancellation and stops the
SDK/provider/tool loop before it resumes.

The same task policy applies to desktop and Telegram: synchronous waiting
coordinators and owned descendants stop; independently dispatched siblings and
unrelated queued requests remain independent. No fallback stops a newer task
when a stale question refers to an already-finished task. Task/turn/tool guards
prevent continuation, automatic retry and rerouting; already completed effects
cannot be undone. A new explicit user request is allowed normally.

Tool abort, bot cleanup and shutdown are *internal* cancellations and do not
invoke the human-cancellation policy again. Cancelled Q&A results retain the
**Questions cancelled** history card without authorizing any action.
Intentional chat cancellation displays **Task stopped.**, not a generic failure
or the machine-facing “do not automatically retry” instruction. Genuine failures
still report redacted diagnostic messages.

## Native Windows notifications

New pending question batches use the existing permission notification policy:
only when the main window is hidden, minimized or unfocused. The title names the
requesting bot; the body only says to open PiKins to review the questions.
Questions, options, paths and answers never appear on the OS surface. Clicking
opens the app and selects the requesting bot, without submitting an answer.

Keys include both bot ID and tool-call ID. Each batch announces once; resolved,
cancelled, replaced and deleted-owner notifications are invalidated synchronously
by the Q&A lifecycle and closed. Stale clicks cannot open newer reused IDs.
Notification failures cannot strand a question or affect decisions. Closing the
application disposes outstanding notifications.

## Checks

- `npm test`: manager lifecycle, real offline SDK cancellation, cancelled history,
  owning-task/queued-work isolation, notification privacy/stale IDs, appearance
  persistence and status DOM stability.
- `npm run sketch-theme-smoke`: fast Electron/CSS visual fixture, upright font,
  pen outlines, assistant-only whiskers, 14/16/21/30/40 px sizes, narrow layouts,
  native focus/hit targets and
  non-leakage into original themes. Prints local screenshot paths; no providers.
- `npm run ui-smoke`: real Electron UI/IPC, all four themes, local fonts, chat and
  control contrast, narrow Q&A layouts, stable motion, reduced-motion checks,
  Ctrl+wheel/typing guards, and adaptive/full-width layouts with collapsed panels.
- `npm run accessibility-ui-smoke`: focused real Electron/IPC coverage of text
  zoom, protected focus, C/S toggles, 40 px reflow and saved chat widths.
- `npm run docfoo-ui-smoke`: KG counts, reading guide, node roles and original/
  sketch themes. See `kg-replay.md` for the snapshot contract and its limits.

These tests use isolated profiles and fixture providers, not paid model calls.
