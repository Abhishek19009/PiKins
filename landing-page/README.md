# PiKins landing page

A standalone static site for PiKins. No site dependencies, build step, remote fonts, analytics, or runtime API calls. The application source is unchanged.

## Preview

From the repository root:

```sh
node landing-page/serve.mjs
```

Open **http://127.0.0.1:4173**. Set `PORT` to use another port. Relative asset URLs also support a GitHub Pages subdirectory or opening `index.html` directly.

## Page

The hero reads **“Reliable teammates for knowledge workers.”** The same wording appears in the footer, browser title and social-preview title. The hero uses two regular-weight, 36px Lato lines beside a circular PiKins project mark, following the academic reference’s biography-and-image layout. Five whole words settle in over 780ms; the original 2px ink-colored underline draws beneath “teammates,” followed by four proportionally scaled pixels using the existing avatar colors. A dedicated gap above the second line keeps the underline clear of the text. The complete entrance finishes at 1.04 seconds, then stays still—no blur, typewriter, rotating text, looping shimmer or replay on theme changes, scrolling or resizing. Markup contains the full readable heading from the start, and reduced-motion, no-JavaScript and print views show its finished state immediately. A page loaded in a background tab waits for first visibility before starting its one-time entrance; revisiting an already-viewed tab does not replay it.

The typography and layout follow the supplied academic webpage: locally hosted Lato 400/700, black 16px body text at 1.3 line-height, regular-weight headings and unboxed sections. Light mode uses the app screenshot’s sage-gray canvas (`#dadfdb`), complementary muted surfaces and borders, and charcoal links, so the captures sit naturally within the page rather than against stark white. Dark mode keeps its black canvas and off-white links. Both use restrained sage accents matching the PiKins logo; printed pages remain white. Inline copy links are underlined so they remain identifiable without bright colors. The centered content is 1000px wide with 30px side gutters, matching the reference’s 1060px page. Navigation stays in normal document flow. The intro pairs text with a 300px circular project mark, which moves above the copy on phones. Its paragraphs use a more relaxed 1.5 line-height, 20px paragraph spacing and 28px gaps between the heading, copy and downloads. Download links and the platform note are left-aligned with the copy; the Windows, Linux and GitHub labels align across each row. Screenshot galleries, numbered features, content and interactions are preserved; the original captures are not modified. Dark mode retains the black canvas with subtle sage active states and hover feedback. The old standalone requirements/FAQ section and footer Credits link have been removed; source attributions remain in `SCREENSHOTS.md`. The feature-summary strip below the hero screenshot has been removed. A distinct “Q&A” section sits after the feature explorer, immediately before Getting started / Download PiKins, with five collapsible questions and generous vertical spacing. They start closed, use native keyboard- and no-JavaScript-compatible disclosure controls, and explain the focus on knowledge workers, Telegram access, free/local models, current hosting limits and the unsigned Windows installer. The SmartScreen answer points to the existing official downloads/checksums and limits any “More info / Run anyway” guidance to an unrecognized-app warning, when the user trusts the download and Windows offers those options. The remote/mobile question comes before the free/local-model question; the answers highlight Cosmic PiKins as a free, built-in endpoint selected by default and note that Telegram still needs a running computer. Getting started also highlights that default and explains how the built-in llama.cpp provider discovers local models served on port 8080 without extra PiKins configuration. There are no separate green section backgrounds, serif display headings, or marketing taglines.

Feature order: **Teammates → DocFoo integration → Browser → Apps → Marimo integration → Security → Study partner → Remote integration**. A separate “Explore features” heading introduces numbered horizontal feature tabs above one selected panel. Teammates opens first; the selected tab has a muted sage background and sage underline. The same numbered feature links and full feature names are used at every screen size. Feature titles and descriptions sit above centered screenshots, with more space between navigation, copy and captures. The tabs wrap into centered rows on narrower desktops, keeping short overflow rows balanced beneath the left-aligned heading. They become a two-column, four-row grid at 720px and below. All eight features remain visible without opening a menu or swiping; long names wrap within their link, and the selected link stays highlighted. Navigation and content scroll normally together, with no pinned controls, nested scrolling or automatic repositioning on selection.

- Screenshot-matched sage-gray/charcoal Light palette and black/off-white Dark palette, with accessible brand-sage accents.
- Locally hosted Lato, matching the reference; font sources and licenses are in `assets/fonts/README.md`.
- **26 selected review scenes**, with native Light/Dark variants: 52 originals and 52 lossless WebP previews. The complete 27-scene review set remains archived. The hero starts with the user-approved human request to Chief, fully visible above all three native handoff cards: DocFoo gathers indexed FlashAttention evidence, Ada designs and Lin implements/tests the prototype. The professional engineering report shows **116/116 actual CPU checks passed**, with a source-derived error chart, coverage tables and linked evidence. Its actual typography is enlarged for readability: 18px body, 40px title and 16px tables/chart labels at 100% page zoom. Report-only Lin follow-ups leave the experiment files/results unchanged. Both themes retain the colored clickable avatar/name chips, “View exchange” disclosures, inline `@mention` chips, browser report, routines, team activity, unpinned sidebar and accessories. This is a fresh genuine workflow using `openai-codex/gpt-6.1-sol` with low reasoning—not an edit of the previous chats. Capturing the completed workflow itself makes no model calls or message/pixel changes. Source artifacts, limitations and all previous framings are documented in `SCREENSHOTS.md` and `captures-review/technical-workflow/PROVENANCE.md`.
- Accessible horizontal feature tabs: Left/Right, Home/End, browser Back/Forward and direct section/gallery links. Switching features preserves each gallery’s selection. Printing and the no-JavaScript fallback include every feature.
- Teammates views run **Chief delegation → Routines → Customization & memory → Any model → Skills → Office**. Each selection updates the summary paragraph, including keyboard selection and direct gallery links; Chief delegation retains the general introduction and GrokBot comparison.
- The intro’s **DocFoo integration** link opens that feature and jumps to its content, including when it is already selected. Regular feature-tab selection stays stationary.
- DocFoo views also update the summary on selection: **Cross-document answer → Collection → Retrieval replay → Evidence limits**. The first view retains the full source-grounding introduction; the others explain their respective views. Keyboard selection and direct gallery links keep the description synchronized.
- Seven keyboard-operated galleries with direct feature labels. Team role, memory, models, skills and routines are visible tabs rather than a collapsed settings section.
- All feature screenshots and the browser comparison use the same centered 900px maximum width as DocFoo, including Study, Permissions and Connected Apps. They shrink uniformly on narrower screens without cropping. Feature copy uses a 900px maximum; the intro follows the reference’s text-and-image grid; the separate Telegram phone illustration retains its natural proportions. Images can still be enlarged; original files are unchanged.
- Chief delegation tells a different story from the intro: the original London railway-station training prompt, Lin’s real Google Maps research, Ada’s fictional exercise and the native browser preview/team activity. This demo uses `openai-codex/gpt-6-luna`; its corrected explicit-selection run and limitations are in `captures-review/london-training-clean/`. Lin chooses Waterloo himself; the original prompt is unchanged. The final report presentation was manually redesigned without bot calls, using larger 28px body / 72px title / 26px table text at normal zoom; its exercise logic and citations are preserved. The FlashAttention intro is unchanged.
- Clarifying questions shows a genuine pending Q&A panel with Goal / Time / Confirm tabs and choices; Routines foregrounds the actual routine editor with execution bot, instructions, daily time and timezone. Both corrected scenes have native Light/Dark captures, verified control visibility and unchanged unrelated assets. Superseded images and capture/cleanup records are in `captures-review/decision-retakes/`.
- Browser sub-tabs run **Persistent browser → Editing workflow**. Each view uses one full-size heading and its description above the sub-tabs, matching the other features without an extra Browser heading. The copy moves back beside each screenshot for print; the original source order also works without JavaScript. Persistent browser opens first with its independent-browser and access-control description, plus a genuine Light/Dark capture of Ada searching public Google Maps for museums in London. Editing workflow contains the editing heading, original description, feature list and accessible draggable before/after comparison. Both panels remain available without JavaScript and in print. The comparison uses matching page scale and framing in both themes; the native embedded-page correction, unchanged chrome and archived originals are documented in `SCREENSHOTS.md`.
- Two oscillator states and the teammate’s notebook inspection.
- Security sub-tabs run **Clarifying questions → Code execution → Notebook write**. The Live Python approval pair remains review-only. Security copy describes workspace-scoped file tools and separate external-access approval, without claiming shell commands are sandboxed.
- A rounded-phone Telegram illustration using Telegram’s official logo and chat wallpaper, familiar light message styling, a clearly labelled example conversation, and a downloadable sample PDF. It is separate from the 26 published capture scenes.
- Original-image inspection, actual-size zoom, native dialog focus containment and Escape.
- System-aware theme selection, remembered manual choice, and cross-tab synchronization.
- Mobile navigation; usable content, images and downloads without JavaScript.
- Help beside GitHub opens a theme-matched, responsive support popup with copy-to-clipboard email (`docfoo.work@gmail.com`) and the public repository’s GitHub issues link. Escape, outside clicks and the close button dismiss it; clipboard failures offer manual copying, and no-JavaScript visitors see the email address directly.
- The app’s own Chief, Ada, Lin and Mira animal-bot avatars perch above the hero screenshot. Chief wears the native wizard hat; Ada wears the lab coat and round glasses; Mira wears the cap; Lin stays unaccessorized. Their original animal seeds and colors are preserved. The avatars now use the app’s exact layered SVGs, subtle 1–2-pixel stepped gestures, ear/tail twitches, blinks and native timings—not large hops or rotations. Hover only reveals a bot’s name. There is no on-page pause button; reduced-motion preferences disable all motion, and each avatar pauses offscreen or in a hidden tab. Without JavaScript they stay still.
- The native cyan DocFoo owl, including its Genie logo screen face, sits at the top right of the Cross-document answer panel. It shares the app’s subtle movement and display animation, has reserved tab-bar space at narrow widths, and disappears with that panel when another DocFoo tab is selected.
- A one-time team-built headline entrance with the restored underline, gentle summary entrance, one-time section fades, feature-copy fades and small hover feedback on buttons and screenshot-enlarge arrows. Motion uses transforms/opacity or short control-color transitions, not blur, screenshot recoloring, zooming or parallax. All screenshot files remain unchanged. Content stays visible with reduced motion and in the print/no-JavaScript fallbacks.
- Instant feature changes without automatic viewport repositioning. No smooth scrolling, auto-advancing galleries, parallax or scroll hijacking. Initial direct links use non-animated positioning. A real browser refresh clears the old section fragment and returns to the hero; incoming shared links and Back/Forward navigation still work.
- One compact setup/download area: Getting started and Download PiKins have equal-size, top-aligned headings in neighboring columns. Three numbered setup rows sit on the left; Windows setup and Portable ZIP occupy the first download row, with an identically sized Linux setup card directly beneath Windows setup. The layout stacks on tablets and phones; download cards keep their icons and titles on one row. Available downloads use matching neutral button borders with no special accent-colored border on Windows setup. Both retain centered labels, full-width, 44px-minimum tap targets and visible keyboard focus; the AppImage control remains muted and disabled. Existing `#workflow` and `#download` links still work.
- Pinned v0.1.2 Windows Setup / Portable ZIP downloads, release notes and checksums. The hero’s “Download for Linux” option is greyed out and marked “Coming soon.” The Linux setup card uses the same styling as Windows setup; only its “Download AppImage” button is greyed out and disabled, with no download URL. Both Linux options use the actual monochrome Tux mark, hosted locally with its license and attribution under `assets/platforms/`.

## Screenshots

Published image records: [`assets/screenshots/manifest.json`](assets/screenshots/manifest.json). Capture methods, models, source credits and limitations: [`SCREENSHOTS.md`](SCREENSHOTS.md).

The reviewed originals and documented native retakes remain under `captures-review/`:

- [All 27 scenes and their variants](captures-review/CATALOGUE.md)
- [Detailed capture notes](captures-review/README.md)
- [Original review manifest](captures-review/manifest.json)
- [Side-by-side review gallery](captures-review/index.html)
- [Superseded initial capture batch](captures-review/initial-batch/README.md)

The review gallery is a separate review tool, not the public site. The site preview server does not expose it, capture logs, development tools, or browser-test artifacts.

## Deploy

Public URL: **https://Abhishek19009.github.io/PiKins/**

GitHub Pages publishes the root of the `gh-pages` branch in the public `Abhishek19009/PiKins` repository. This checkout’s `origin` is `PiKins-source`; do not push website files over the public repository’s `main` branch. To update the site, copy only the files below to the deployment branch’s root, commit, and push `gh-pages`. GitHub Pages redeploys automatically. The app’s main branch and releases are not changed.

Publish only:

```text
index.html
styles.css
main.js
theme-init.js
assets/
SCREENSHOTS.md
LICENSE
.nojekyll
```

Keep `.nojekyll` empty to serve the static files without Jekyll processing. In the public repository’s **Settings → Pages**, use **Deploy from a branch**, **gh-pages**, **/ (root)**. Social-preview metadata in `index.html` uses the absolute public URL.

Do not publish `captures-review/`, `tools/`, `.work/`, or `artifacts/`.

Downloads are pinned to release assets, not guessed filenames or a runtime GitHub lookup. When publishing an app version, update both download URLs, version labels, release URL, and checksum URLs together.

## Checks

```sh
node landing-page/tools/check.mjs
node landing-page/tools/run-browser-check.mjs
```

The first checks markup, assets, all 52 published original/preview hashes, source-manifest correspondence, Telegram-example labelling, the sample PDF, and static server boundaries. The second uses the parent app’s installed Electron to check one-feature-at-a-time layout, real pointer/keyboard selection, horizontal tab geometry and section spacing, direct links and history, the two-column mobile grid, real touch and keyboard selection, synchronized native page scrolling, stationary feature selection, compact setup/download geometry and usable download targets, print fallback, uniform feature capture sizes across all gallery panels, themes, academic font/color/width matching, headline typography and accessible name, one-shot stagger/underline/pixel timing and absence of blur, stable two-line geometry, underline clearance, relaxed intro spacing and left-aligned downloads at ten widths, reduced-motion/no-JS headline fallbacks, five native layered avatars, bounded whole-pixel gestures and blinks, DocFoo’s Genie face and panel-specific visibility, no pause control, offscreen suspension, safe avatar/tab placement at ten widths, seven galleries, comparison controls, dialogs, reduced motion, denied storage, no-JS content and all image loads. It also produces desktop/mobile previews in ignored `artifacts/`. It uses its own test profile and has a 60-second process-tree timeout.

To reproduce or verify the page-only avatars and exact native motion from the app’s renderer (uses the repository’s installed TypeScript; does not start the app or touch a profile):

```sh
node landing-page/tools/export-team-avatars.cjs
node landing-page/tools/export-team-avatars.cjs --check
```

This writes the three accessory-variant SVGs, static DocFoo SVG, local `avatars.js` enhancement and native `motion.css`. The latter two preserve the app’s layer structure, pixel paths, logo transform, gesture keyframes and timing. The original four avatar assets and all screenshot files stay unchanged.

To republish the reviewed screenshot pairs (requires Pillow):

```sh
python landing-page/tools/optimize-images.py
```

This verifies the review hashes, copies originals without alteration, generates lossless native-dimension WebPs, records hashes, and removes obsolete images only from the dedicated published screenshot directory. It does not modify the review set.

## Licenses

Site code and PiKins-owned assets: MIT. Lato and the retained, unused Inter font: SIL Open Font License, included under `assets/fonts/`. Paper excerpts, figures, service marks and Marimo retain their respective rights; see [SCREENSHOTS.md](SCREENSHOTS.md).
