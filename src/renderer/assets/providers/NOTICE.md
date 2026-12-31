# Provider logo assets

Except for InferX, llama.cpp, Radius and TypeSafe AI (see below), the provider marks in this directory are unmodified assets from LobeHub's `lobe-icons` project, `packages/static-svg/icons/`, commit `79b551cf26aab9ea4ac701fb807160950a5b860f`. `SOURCES.json` records each original filename and SHA-256 digest. The matching MIT license and copyright notice are included as `LICENSE.txt`.

`src/renderer/providers/provider-logos.ts` selects these local files using explicit, allowlisted provider IDs. It does not trust display names to recognize brands and never loads remote logo URLs. Artwork is not duplicated in JavaScript. The build copies the assets and all notices into `dist/renderer/assets`.

Colour variants preserve the recognizable brand colours where available. Monochrome marks can be inverted by app CSS for the Dark theme; colour logos must not be inverted. Provider and product names/logos may also be trademarks; the MIT copyright license does not grant trademark rights. Use these marks only to identify the corresponding providers and do not imply endorsement.

## llama.cpp

`llamacpp.svg` is the official orange llama.cpp icon from `ggml-org/llama.cpp`, `media/llama1-icon-transparent.svg`, commit `9c2e0e491a822adae1f0b1c831adb4160057d24f`. Editor metadata and unused styles were removed; paths and colours are unchanged. Its MIT license is included as `LLAMACPP-LICENSE.txt`. Source and digest are recorded in `SOURCES.json`.

## Radius and TypeSafe AI

`radius.svg` is the official Radius mark from the favicon linked by [Radius's website](https://radius.earendil.com). Its system-theme CSS was replaced with a fixed dark fill so PiKins controls Light/Dark inversion; the path is unchanged.

`typesafe.svg` is the official mobile logo extracted from [TypeSafe AI's website](https://typesafe.ai/). The page-only ID/overflow metadata was removed, an SVG namespace was added, and its white CSS fill variable was resolved to dark ink for PiKins' monochrome theme inversion; the path is unchanged.

`SOURCES.json` records the original sources, modifications and SHA-256 digests. These marks remain the property of their respective rights holders and are used solely to identify the corresponding providers. They are **not** LobeHub assets and are **not** covered by `LICENSE.txt`; no ownership, general redistribution license, partnership or endorsement is claimed.

## InferX

`inferx.svg` is the unmodified official symbol from [InferX's media kit](https://inferx.net/media), downloaded from `https://inferx.net/inferx-logo-symbol-media.svg`. The media kit provides the symbol for brand references where space is limited; PiKins uses it solely to identify the connected provider. Its original filename, source URLs and SHA-256 digest are recorded in `SOURCES.json`.

The InferX artwork remains the property of its respective rights holder. It is **not** a LobeHub asset and is **not** covered by the MIT license in `LICENSE.txt`; no ownership, general redistribution license, partnership or endorsement is claimed. The black symbol is displayed in black in Light and inverted to white in Dark, using the same monochrome presentation as other providers.
