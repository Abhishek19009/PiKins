# Private development / public distribution

This runbook is the repeatable local development and publication process for PiKins and DocFoo CLI. All repository defaults are `main`. Both projects build and test locally; there are no GitHub Actions workflows.

| Product | Private source/history | Public downloads |
| --- | --- | --- |
| PiKins | `Abhishek19009/PiKins` | `Abhishek19009/PiKins` |
| DocFoo CLI | `Abhishek19009/docfoo-cli` | `Abhishek19009/docfoo-cli` |

## Boundaries

- Push implementation, tests, development notes and automation **only to the private source repo**. Each checkout's `origin` must be its `*-source` URL. Private source repositories must not contain app GitHub Releases; publish those only to the public destination.
- Public Git history is created independently. Never use `git push --mirror`, share source refs or force-push private history into the public repository.
- `distribution/release.json` is the per-product configuration. `distribution/public/` is the entire explicit public-file allowlist. PiKins has four documentation/license files; DocFoo adds its two installer bootstraps. `scripts/distribution.mjs check` rejects additional files, symlinks, license mismatch and stale installer copies.
- Public release tags point to public documentation commits. GitHub's automatic source archives therefore contain documentation/bootstraps, **not application implementation**.
- Binaries still contain runtime code. Electron ASAR/minification is packaging, not a secrecy guarantee. GitHub visibility does not revoke prior MIT grants or recall previously public DocFoo source.
- MIT is used for both products. Third-party licenses/attribution remain separate; audit required notices and redistribution terms (including native runtimes/models) before a new public version. A root MIT file is not a complete third-party license audit.

## Development loop

1. Check `git remote -v` and `gh repo view --json visibility,nameWithOwner` before the first push on a machine.
2. Work on `main` or a feature branch; source pushes and PRs do not trigger builds, tests or releases. Direct pushes remain allowed for the solo-maintainer policy.
3. Run builds, offline tests and public-file checks locally before pushing. Never commit provider keys, `.agent/`, `.pi/`, profiles, `.deployment-cache/` or generated release directories.
4. Use PRs for review where useful; the source PR template includes privacy, release and license checks.

PiKins (Windows x64, Node.js 24):

```bash
npm ci
npm run distribution:check
npm run distribution:test
npm test
npm run smoke
```

`npm test` and `npm run smoke` each run the local build first.

DocFoo: `cargo test --workspace --locked`, `cargo clippy -p docfoo-cli --no-deps --locked -- -D warnings`, then `bun install --frozen-lockfile` and `bun test` in `sidecar/`; deployment tests are `node --test scripts/distribution.test.mjs`. Use Rust stable, Node 24 and Bun 1.3.11 locally. Declared Rust MSRV requires a separate local check. Strict Clippy is scoped to CLI code with `--no-deps`; existing vendored-crate lint warnings are not converted into deployment-blocking errors or silently fixed.

## Local publishing credentials

Authenticate the local GitHub CLI with `gh auth login` and configure Git credentials with `gh auth setup-git`. The distribution helper validates both repositories, so authentication must allow reading the private source repository and writing Contents in the public destination.

For separate, narrowly scoped credentials, supply `SOURCE_READ_TOKEN` for private-source reads and `GH_TOKEN` for the public destination. The public token should be a fine-grained PAT limited to that product's public repository with **Contents: read and write** (Metadata read is implicit). Supply credentials securely only for the synchronization/publishing commands, not dependency installation, builds or tests. Never paste tokens into chat, commit them or echo them.

Repository Actions secrets and the `public-release` environment are no longer used. Maintainers should remove obsolete `PUBLIC_RELEASE_TOKEN` secrets/environments in GitHub Settings and revoke tokens that existed only for Actions. Removing workflow files does not remove those remote settings.

After authentication, run the local `sync` command below. An already-synchronized run exercises reads but not a push; use a small, reviewed public-documentation change to verify actual Contents write access. Never test publishing by reusing an existing version.

## Public documentation updates

Edit `distribution/public/`, run the check/tests, review and commit privately. DocFoo's root installers are canonical; copy an intentional installer edit into `distribution/public/` before running checks.

```bash
node scripts/distribution.mjs check
node --test scripts/distribution.test.mjs
node scripts/distribution.mjs sync
```

`sync` requires authenticated `gh` and working Git credentials (`gh auth setup-git`), validates repository names/visibility/default branches, clones only the public repo into a temporary directory, rejects tracked files outside the allowlist and commits only the allowed files. It never pushes the source checkout. It is idempotent and refuses unexpected public files rather than deleting them.

There is no automatic public sync for development pushes. Run synchronization and publishing sequentially; do not run concurrent commands against the same public destination.

## New version → verified draft → public release

**Maintainer-authorized v0.1.1 Markdown refresh:** the maintainer explicitly requested updating the existing public v0.1.1 release with the DocFoo Markdown/math rendering corrections and fresh binaries, with source pushed only to the private repository. Back up and verify the published originals, build/test/verify the replacements, then use the same exact-release draft-to-public asset replacement procedure below. Preserve the release ID, public tag target and all private tags/history. Do not claim that scanner-assembly omissions are fixed. This request authorizes only this refresh, not future same-version replacements.

**Maintainer-authorized v0.1.1 collection-deletion refresh:** the maintainer explicitly requested publishing the bot-collection deletion feature under v0.1.1. Use the same backed-up, verified draft-to-public asset replacement procedure below, retaining the release ID and public tag. Include the already committed development/test Windows identity isolation fix. Keep public notes limited to user-facing changes, with no internal validation details, em dashes, or speculative user notices.

**Maintainer-authorized v0.1.1 icon refresh:** replace only the three PiKins v0.1.1 download assets after backing up and verifying the published originals and checking the rebuilt packages locally. Preserve the public release ID and tag by temporarily making that exact release a draft, replacing its three assets, verifying uploaded sizes/digests, and republishing as Latest. Keep all private tags/history unchanged. This explicit exception does not authorize future same-version replacements or weaken the normal distribution helper's overwrite refusal.

1. Choose a **new** semantic version during routine publishing. A second explicit maintainer exception on 2026-10-15 authorizes replacing PiKins v0.1.0 for the requested UI refinements. Back up and verify the previous release metadata/assets first, build and verify the replacement locally, delete only the exact superseded public Release ID, then publish a verified replacement draft under the same public tag. Preserve all private source tags/history. Existing v0.1.0 clients must manually re-download because version-based updates do not detect same-version rebuilds. This exception does not change the normal new-version rule. The maintainer explicitly authorized the 2026-10-14 public PiKins and DocFoo app-series resets to v0.1.0, preserving private source history/tags and DocFoo's `deps-v1`. This is a one-time exception, not permission for future release/version reuse. PiKins: update `package.json` and `package-lock.json` (`npm version X.Y.Z --no-git-tag-version`). DocFoo: update `[workspace.package].version` in `Cargo.toml` and refresh/commit `Cargo.lock` (`cargo check --locked` verifies it after regeneration as needed). Sidecar's package version is internal; packaged CLI version comes from the workspace manifest.
2. Write reviewed, user-facing notes in `distribution/release-notes.md`, removing `REPLACE_ME` and following the product's established release-note style. Do not use em dashes in release notes. Include product changes, downloads, requirements/platforms, relevant limitations and unsigned status. Keep validation sections, test counts, smoke/fixture details, build provenance, development tooling and AI-assisted development details out of public release notes; record those only in private deployment records/logs. Never auto-export private commit logs.
3. Update public docs/installers if needed. Run local checks and commit/push to private `main`. Optionally annotate a private version tag to retain your own release audit trail; never copy it to public Git.
4. From a clean checkout of that commit, run `preflight` below with `X.Y.Z` (no `v`). Stable and prerelease inputs are validated and must match the committed manifest. Record `git rev-parse HEAD`, tool versions and actual local test results privately; do not change source while building/staging.
5. Build/test locally on Windows x64 for PiKins; Windows x64 and Ubuntu 22.04 x64 for DocFoo. For PiKins run `npm run release:win`, then `node scripts/smoke.mjs --packaged`. DocFoo builds Rust and its matching frozen-lockfile sidecar; Windows includes MSVC runtime DLLs. Platform compatibility beyond these targets is not asserted. Future packages include MIT license files; historical bytes are unchanged.
6. `npm run release:win` first runs `scripts/verify-package.mjs` to check bundled workers/license notices and reject profiles, credentials, ignored caches, private source and source maps from the ASAR/ZIP. Stage only the exact expected release filenames and SHA-256 manifest, then run `verify` below. No source, unpacked build directory, debug maps, logs or arbitrary glob output is uploaded to public Releases.
7. Run `sync`, then `publish` below to create a **public draft** and verify uploaded sizes and SHA-256 digests (or re-download if GitHub supplies no digest). No private GitHub Release is created. `X.Y.Z-*` is marked prerelease. Existing versions are refused: **never overwrite an asset**. A failed partial draft remains private; inspect/delete that draft before rerunning, or repair it deliberately after verification. Do not replace a published version.
8. In the public repository, review notes, asset list, checksum values, license/third-party obligations and an actual fresh-profile installation. Publish the draft only when satisfied. Ensure the intended stable product release is marked **Latest**; `deps-v1` must never be the latest CLI. Document provider/network tests accurately; offline fixtures are not live paid-provider tests.
9. Verify anonymous download URLs, `releases/latest`, DocFoo setup/model URLs and existing client update behavior. Keep private local build/test provenance for the version.

Local staging and draft publication commands:

```bash
node scripts/distribution.mjs preflight --version X.Y.Z --notes distribution/release-notes.md
node scripts/distribution.mjs verify --version X.Y.Z --artifacts /path/to/only-release-files
node scripts/distribution.mjs publish --version X.Y.Z --artifacts /path/to/only-release-files --notes distribution/release-notes.md
```

`publish` always creates a draft. It does not synchronize docs implicitly; run `sync` separately first. For PiKins, copy only `PiKins-X.Y.Z-win-x64-setup.exe`, `PiKins-X.Y.Z-win-x64-portable.zip` and `SHA256SUMS.txt` out of `release/` into an otherwise empty staging directory (the normal directory also contains unpacked/build metadata). DocFoo's combined staging directory must contain exactly both platform archives and both sidecars.

## Initial migration / repeating this for another product

Initial deployment preserves source history by renaming existing GitHub repositories rather than recreating source repositories:

1. Record remotes, clean status, branch names, repository settings and release metadata. Confirm intended visibility and license with the maintainer. Keep originals until destination verification completes.
2. Make DocFoo's existing source repo private **before** renaming it; keep PiKins private. Rename them to `*-source`. Rename DocFoo's branch to `main` through GitHub's branch-rename API and locally, then update private `origin` URLs. Renaming is not a secrecy measure; known old URLs may temporarily redirect until public names are recreated.
3. Create **new**, public product repositories with independent documentation-only Git history on `main`; seed only the public allowlist. No old implementation commits/tags enter public Git. Public issues/private vulnerability reporting are enabled; wiki disabled. Private source issues are also enabled, with no wiki.
4. Configure local GitHub CLI authentication with appropriate repository permissions. Push source changes/history only to private origins. Keep pre-migration original releases privately only until destination verification and approved retirement are complete.
5. From each source checkout run `node scripts/distribution.mjs migrate`. It lists all source releases, refuses exposing drafts, preserves original title/body/prerelease flags, and appends a clearly labeled historical-migration note. It downloads and verifies asset bytes against SHA-256 sidecars/manifests, GitHub digests and the pinned DocFoo model hash. Unchanged assets are staged, verified again at the destination, then published in chronological order. Existing matching destination assets are verified, never clobbered; interrupted drafts can resume. Finally it restores the original latest product version.
6. Metadata and downloaded originals remain in ignored `.deployment-cache/`; private originals are initially retained for migration recovery, not permanent duplicate distribution. Migration changes GitHub publication timestamps/release IDs and public tag targets; original timestamps are recorded in notes/backup, not falsely claimed preserved. Historical `/master/` installer text is retained verbatim with an appended warning pointing to current `/main/` documentation. No `master` compatibility branch is created.
7. Check all four visibilities/defaults/remotes, public tracked-file allowlists and all destination digests. Smoke-test anonymous API/download/setup URLs.
8. With maintainer approval, retire historical private Releases using the verified cleanup below; preserve source Git tags/history and local backups. Record the final outcome in `docs/DEPLOYMENT-STATUS.md`.

For a new product, copy this runbook and the identical `scripts/distribution.mjs` + test helper, supply product-specific config/public files and documented local build/release commands. Keep source and public names separate and use explicit asset lists. Extend reviewed allowlists only when necessary; never replace them with recursive source copying.

## Retire historical private Releases

Run this once after migration verification, from each private source checkout. This is a maintainer-only local operation, not a development-push or release-publishing workflow.

```bash
# Read-only verification: no deletion unless --apply is supplied.
node scripts/distribution.mjs retire-private
# After approval, remove only verified private GitHub Releases and their assets.
node scripts/distribution.mjs retire-private --apply
```

The helper validates both repo names/visibilities/default branches, verifies the entire private inventory against published public counterparts, and checks original notes/title, prerelease status, exact asset names/sizes and SHA-256 digests. Missing API digests require downloading/hashing the assets; unverified files or public drafts block retirement. No deletion starts if any counterpart fails verification.

Apply rechecks live counterparts, deletes by exact **private release ID**, records progress in ignored `.deployment-cache/private-retirement-*.json`, and checks that source Git tags are unchanged and private Releases are empty. It never deletes source tags/commits or public Releases/assets. An interrupted cleanup can be re-run for the remaining originals; an empty source release list is a no-op. `migrate` also becomes a no-op after retirement and does not overwrite the original local migration backup.

## Failure and rollback

- Visibility/naming migration does not erase existing local clones, previously public code or old license grants. Recovery is operational, not a recall mechanism.
- Source repos/history/tags and the local migration cache remain available. Private original Releases exist only until approved retirement; afterward the verified public Releases and local backups retain the binary recovery copies. Do not recreate private Releases as a routine distribution mirror.
- Wrong docs: revert the public-template change privately, then sync; do not force-push public history.
- Failed new draft: leave unpublished, inspect local command output, correct source/notes and deliberately remove the abandoned draft before retrying. Uploaded drafts are not proof of a successful release until verification passes.
- Bad published binary: add a warning/deprecate the release and ship a **new version**, not replacement bytes under an old version. Preserve checksum/audit evidence.
- Suspected token leak: revoke it immediately, inspect destination activity and provision a newly scoped token. Never echo tokens to debug credential problems.
