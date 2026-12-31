# PiKins application updates

## User experience

Settings & providers → General includes an **Update** card. The card displays the running Electron application's version as `PiKins <version>` and **Check for Updates**. Opening Settings does not contact GitHub.

A click checks the latest **published stable** release in [`Abhishek19009/PiKins`](https://github.com/Abhishek19009/PiKins/releases). If the version is newer, the app downloads the matching Windows x64 artifact, verifies its size and SHA-256 against `SHA256SUMS.txt` (and GitHub's asset digest when present), then prepares installation and restart. Equal/older versions are never installed; drafts/prereleases and source-code archives are not selected.

- **Installed app:** uses `PiKins-<version>-win-x64-setup.exe` (also recognizes legacy `-Setup.exe` assets). The independent Windows worker waits for the old process to exit, runs NSIS in silent update mode with `--updated --force-run` and the existing install directory, and lets NSIS reopen the app. Administrator consent may be required for a protected/per-machine installation.
- **Portable app:** uses `PiKins-<version>-win-x64-portable.zip` (also recognizes legacy unlabelled `.zip` assets). A bounded, streaming extractor stages only app-owned Electron paths on the same volume. The worker preserves the old files, promotes the staged files, reopens the app, and retains rollback copies until the new version confirms startup. Sibling documents/workspaces are not replaced. Portable mode is not converted into an installed app.
- **Active work:** downloading is allowed, but running bots, pending approvals/questions, scans, recordings/transcriptions, provider logins, settings actions, backups/restores, Telegram work, installs and open Marimo notebooks block restart. The card instead shows **Restart & Install**. A later click reuses the verified download; it does not automatically interrupt or replay work.
- **Development/non-Windows-x64 builds:** show the running version but disable installation. A source checkout must never replace itself with a release binary.

Save unfinished UI drafts before requesting an update. Saved app data, credentials, conversation/session references, plugin installations and notebooks remain in place. Update shutdown is distinct from restore teardown and does not uninstall Marimo.

## PiKins identity

PiKins uses `com.pikins.app`, `%APPDATA%\\PiKins`, `pikins.sqlite` and PiKins-specific serialized formats. It does not read or migrate another product's profile. The updater accepts only PiKins-named assets, `PiKins.exe` and the current PiKins uninstaller.

Windows source runs use `com.pikins.app.dev`; development and packaged smoke runs use `com.pikins.app.smoke`. Both entrypoints apply this policy before window creation so Electron development/test shortcuts cannot claim the installed app's taskbar identity. A legacy `Electron.lnk` with the production ID can cause Windows to show Electron's taskbar icon even when the installed executable and icon are correct. Repair only a shortcut verified to target this checkout's development Electron executable and carry the production ID: back it up, remove that conflicting shortcut, refresh shell associations, and reopen the installed `PiKins.lnk`. Do not delete unrelated Electron shortcuts, profile data, or system-wide icon caches.

The public repository is `Abhishek19009/PiKins`; private source is `Abhishek19009/PiKins`. The maintainer authorized replacing the initial v0.1.0 preparation with binaries containing the correct updater URL and complete PiKins identifiers. Future releases must use new versions and immutable artifacts.

## Trust and recovery

The app uses an anonymous GitHub lookup, exact public-repository asset URLs and HTTPS-only allowlisted redirects. Renderer IPC cannot choose URLs, repositories, versions, processes or target directories. No updater credentials or provider/model calls are involved. Downloads are manual; there is no background update poll.

Current release binaries are unsigned. HTTPS and matching checksums verify delivery integrity; they are **not** a replacement for Authenticode signing or a signed independent update feed. Only maintainers should publish verified, reviewed releases through the local build and deployment process documented in [DEPLOYMENT.md](DEPLOYMENT.md).

Temporary downloads, worker and plans use an unpredictable per-user temp directory `pikins-update-<UUID>`. Portable staging/rollback folders are hidden-named children of the application folder. The worker rechecks checksums before handoff and replacement, refuses links/path traversal, and writes a recovery journal before each rename. Failed portable promotion/startup restores the old app **only when the profile compatibility declaration is unchanged and startup was not acknowledged**. If a migration may have changed compatibility, rollback and automatic reopening of old binaries are blocked. The updated app, current profile and previous app files remain available for repair; no stale profile snapshot is restored over newer work. Failure reports appear on the next startup. Installer failures retain the downloaded installer and report that manual reopening/repair may be necessary; the app does not claim NSIS offers portable-style rollback.

If Windows stops a portable update mid-transaction, preserve `.pikins-update-backup-<UUID>` in the app folder. Close any PiKins processes and run its copied recovery helper from that folder:

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\recover.ps1 -Recover
```

Recovery is idempotent and touches only the app-owned paths recorded in that backup. It refuses a changed/unknown profile compatibility declaration or an already acknowledged update. Do not delete rollback copies until recovery is complete, and do not manually downgrade a migrated profile.

## Profile compatibility

PiKins starts its own SQLite profile. Current startup durably declares `.pikins-profile-format.json` before Store initialization, restore recovery or transcript use. The portable update journal records that declaration. A changed declaration blocks binary rollback; it is not a full-profile backup. Future incompatible profile changes must update the declaration before changing data. This recovery mechanism protects PiKins's own future updates; it is not a legacy-product migration layer. See [PERSISTENCE.md](PERSISTENCE.md) for database, backup and recovery details.

## Maintenance and testing

- Version source: `app.getVersion()` / packaged `package.json`; update target: GitHub `/releases/latest`.
- Release artifacts remain the existing EXE, ZIP and `SHA256SUMS.txt`; no `latest.yml` or source-repository Releases are required.
- NSIS one-click/run-after-finish behavior is explicit in `package.json`. The Windows worker and native PowerShell launcher are copied into `dist/main` by `scripts/copy-assets.mjs`, then into the temporary work folder. The launcher creates a hidden, breakaway process so Electron cannot kill the updater when it quits. Windows policies that prohibit this fail before teardown/replacement; provider environment values stay in memory, not the plan.
- Cancellation removes the matching pending token and writes a nonce-bound cancellation marker. The independent worker checks cancellation while waiting and immediately before replacement. Startup acknowledgment is nonce/version-bound and follows core setup and renderer loading, not the early startup shell.
- Tests cover URL/version selection, redirects, size/hash failures, safe ZIP extraction, duplicate clicks, deferred/retry behavior, teardown preservation and actual Windows file promotion/rollback with harmless fixture files. Electron UI smoke exercises progress/errors/deferred restart through the real preload/IPC boundary using offline hooks; it never installs or restarts a real app.
- `npm run startup-smoke` checks usable early controls, blocked early work and real repair/settings access with corrupt optional data and deliberately stalled optional initialization.
- `npm run update-profile-smoke` runs four offline, independently packaged Electron fixture scenarios through the real Windows launcher/worker: migrated-profile failure, compatible rollback preserving newer work, acknowledged success and canceled handoff. It confirms the worker survives its launching app's exit. Fixture profiles/binaries are temporary; no real app installation is replaced.
- A real installed/portable upgrade using two full shipping versions remains a release acceptance test. The maintainer explicitly authorized the one-time public release reset to v0.1.0 on 2026-10-14. Future updates must use new versions, verified public drafts and maintainer review; the reset is not permission to replace future published bytes.
