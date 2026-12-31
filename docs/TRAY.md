# System tray and background work

**X / Alt+F4 hides PiKins to the system tray**, removing its window from the taskbar without shutting down the app. The minimize button still minimizes normally.

- Click/double-click the PiKins tray icon, choose **Open PiKins**, click an app notification, or launch PiKins again to restore the existing window. A minimized window is restored before focusing.
- Choose **Quit PiKins** in the tray menu to stop background services and exit. Existing DocFoo maintenance confirmation is shown in the restored app window. Cancel leaves the app running. Quit waits for safe cleanup and refuses while initial startup, a backup or a verified update handoff is in progress.
- Bots, scheduled routines, Telegram, compaction and other services continue while hidden. Browser pages, notebooks, pending decisions and unsent UI drafts stay in the existing window; no renderer is discarded or recreated.
- Verified update/restore restarts and Windows OS shutdown remain exit paths. Startup-error windows can still close normally. Forced termination/OS shutdown can interrupt unfinished work; hiding the window does not.

This is not an autostart service and does not prevent computer sleep. Background tasks require the app to remain running and the computer awake/online.

## Memory

No speculative memory optimization was added. Chromium's existing hidden-window throttling and PiKins' existing idle Pi/browser cleanup remain unchanged. Chat rows are already virtualized; hiding does not unload Electron or guarantee a large RAM reduction. Memory reclamation remains dependent on Chromium/V8 and the OS.

Tests: `tests/tray-lifecycle.test.mjs` and `tests/app-tray.test.mjs` cover safe shutdown guards and real native Electron close/hide/draft preservation/background timers/reopen/quit. `npm run feature-ui-smoke` also hides the actual app while an offline bot run is active and verifies its UI draft and work survive.
