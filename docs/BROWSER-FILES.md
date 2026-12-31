# Local browser previews

`navigate` and the browser address bar accept HTTP(S) URLs, bare domains, `file://` URLs, and absolute or workspace-relative file paths. Examples:

```text
preview.html
output/report.pdf
C:\Projects\Demo\image with spaces.png
file:///C:/Projects/Demo/report.pdf#page=2
```

Select a coding workspace first. Bare existing filenames are resolved there; an explicit `https://` URL always opens the website. Raw paths keep literal characters such as spaces, `%`, and `#`; use a file URL when you want URL query strings or PDF page fragments.

Chromium renders browser-supported HTML, PDFs, images, text, audio/video, and other compatible formats directly. There is no extension allowlist or file conversion. Unsupported formats may not render; downloads remain disabled. Normal `file://` web restrictions still apply (for example, some JavaScript modules/fetch-based apps need an HTTP development server).

## Visualization

Use `read_page` for readable HTML/text and an approved `screenshot` for rendered layout, diagrams, PDFs, and images. PDF/image contents may not appear in a DOM text snapshot. Screenshots use the active tab; `new_tab:true` opens and activates a separate preview. Back, forward, reload, and existing browser privacy controls also apply to local previews.

The browser tab bar is visible in both the space overview and expanded browser. Click a tab to view it, **+** to open one, or **×** to close an individual tab. Titles, loading/privacy indicators, and comment counts distinguish tabs. Arrow keys, Home, and End switch focused tabs. There are at most eight tabs per bot; each bot keeps its own tabs. Closing tabs is disabled while that bot is working; closing a tab with annotation drafts asks for confirmation.

## Comments on a page

Expand a local HTML preview and click **Comment**. The sidebar is called **Send comments to bot**:

1. Click the areas you want to change (up to eight). Click an area again to deselect it. No modifier keys are needed. **↑** lets you choose a larger area.
2. Write a comment and click **Add comment**. One comment can cover multiple areas; you can edit or remove it before sending. Selection and comment labels appear side by side on the page.
3. Click **Send comments** when the bot is idle. A valid comment still in the editor is saved first. Chat shows only the file name and your numbered comments; selectors, HTML snippets and editing instructions remain private model context. Earlier comment messages are cleaned up when displayed too.
4. Follow progress and read the bot’s update in the same sidebar. Required permissions and questions for this request can be answered there without leaving the preview. **Allow action type** remembers eligible actions (including file edits) for this bot and its subagents in the current workspace until app exit, workspace change, or revocation in Permissions; matching pending requests are covered too. Actions requiring individual consent still show **Allow once**. Normal write permissions still apply. When the bot finishes, its response stays visible and the preview refreshes without switching tabs. Failed/stopped requests keep your comments for retry; new comments added during a request are not discarded.

The sidebar uses fixed **18 px** text for comments, the editor and bot replies, with **16 px** instructions, labels, approval/Q&A controls and code details. It is independent of the chat text-size setting and Ctrl+wheel text sizing. Controls wrap and the sidebar scrolls in smaller windows. Previewed HTML and its browser zoom are unchanged.

Close the sidebar (or click **Comment** again) to leave comment mode and return to normal browsing. There is no separate selection/pause control, and Escape does not clear the selected areas.

Unsent drafts belong to a bot, tab, and file. They survive tab/bot switching and reloads during the current app session, but closing the tab/browser or app discards them. Navigation to a different file keeps the old file's comments in that tab for when you return. You can continue annotating while the bot works, but sending waits until it is idle.

Annotation mode uses an isolated, sandboxed preload and temporary outlines, with no page-accessible app API. It does not save annotation markup into the source file. Normal page clicks and agent input are suppressed while the comments sidebar is active; closing it restores page interaction. Supported documents are local HTML/XHTML, not websites, PDFs, or images. Selection targets the top-level document DOM (embedded frames/plugins are selected as whole components, not their inner documents); component snippets may be truncated or generated, so the bot must reread the source before editing. Comments are limited to 2,000 characters, 20 per file, and a bounded batch size.

## Permissions

- Files inside the selected workspace can load neighboring HTML resources anywhere within that workspace.
- For external files, read consent explicitly covers the containing folder and its descendants so styles, scripts, and images can load. Unrelated folders remain inaccessible unless separately authorized.
- Every file request, including images, scripts, and iframes, checks canonical paths and symlink destinations. The browser has no Node integration, stays sandboxed, and keeps web security enabled.
- External preview scopes expire on permission revocation; all scopes expire on workspace change or browser close. Paused/private pages remain inaccessible to the bot, and screenshots still require their own approval.
- Local preview scopes and tabs are not restored after app restart. Opening a file grants neither writes nor another bot access.

## Checks

```bash
npm run build
node --test tests/browser-files.test.mjs tests/browser-annotations.test.mjs tests/navigation.test.mjs
npm run browser-files-smoke
npm run browser-workspace-smoke
```

The native Electron smoke checks HTML styles/scripts/images, standalone images, actual rendered PDF pixels, screenshots, history, denied linked resources, and external read/revocation behavior without provider calls or a real user profile. The browser workspace smoke additionally exercises the real tab bar, isolated multi-component selection under strict CSP, parent selection, comment editing/removal, draft retention, privacy/ownership gates, failed-send recovery, busy-bot drafting, inline progress/approval/final feedback, clean chat messages, and an actual approved original-file write with preview refresh. It also checks fixed 18/16 px comment typography while changing the chat preference through 14/16/24/40 px and using Ctrl+wheel, readable approval/Q&A controls, narrow-window reflow, retained editor drafts and preview font/zoom isolation. Optional screenshots are saved only in the smoke's temporary profile.
