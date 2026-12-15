# HoloGrounds Battlemaps (Foundry VTT v13–v14)

Cloud-streamed battlemap manager for [HoloGrounds](https://www.patreon.com/hologrounds). Browse the full library inside Foundry VTT, download only the maps and variants you want on demand, switch weather/eras live without disturbing tokens, and roll Encounter Ideas straight from the table.

## Features

- **Ultra-lightweight install (~350 KB):** No multi-gigabyte module downloads — maps, audio, and scenes stream directly from global Cloudflare R2 edge storage on demand.
- **Map Library (`ApplicationV2`):** Search by keyword, filter by **Free / Unlocked / In World** and **16 thematic tags**, preview every variant (`Day`, `Night`, `Storm`, `Snow`, `Post-Apoc`, etc.) before downloading, and choose **Static (WebP)** or **Animated (WebM/MP4)** per variant.
- **Patreon Integration:** Connects seamlessly via Patreon OAuth in your browser — supports **Free (Showcase)** and all Patreon tiers (**Stranger**, **Bounty Hunter**, **Sheriff**, **Special Holiday**, **Wild Card**, **Mayor**).
- **On-Scene GM HUD:** Bottom control button on the left toolbar (GM-only) switches scene variants, eras, lighting, audio, darkness, and managed walls on the fly while preserving tokens, fog of war, combat, and GM-placed objects.
- **Encounter Ideas:** Preview map-specific `1d4` encounter tables in the gallery, whisper rolls to the GM or reveal them in chat with one click, or auto-import native `RollTable` documents.
- **Hosting Support:** Works out of the box on local Foundry, S3, and **The Forge**.

## Installation

1. Open Foundry VTT **Setup → Add-on Modules → Install Module**.
2. Paste this Manifest URL at the bottom:
   ```
   https://github.com/hologrounds/hologrounds-battlemaps/releases/latest/download/module.json
   ```
3. Click **Install**, enable **HoloGrounds Battlemaps** in your world's **Manage Modules**, and click the **HoloGrounds** button in the **Scenes** sidebar (GM only).

## Privacy & Anonymous Telemetry

By default (`Share Anonymous Usage Stats` enabled in Module Settings), catalog and download requests include an anonymized installation UUID and Foundry major generation (`v13`/`v14`) so the creator can track active installations and popular maps. No personal data beyond Patreon tier verification is collected, and anonymous catalog telemetry can be toggled off at any time in Module Settings.

## License

Module wrapper code in this repository is licensed under the MIT License (`LICENSE`). Battlemap artwork, videos, audio tracks, and scene packs streamed via Patreon/Cloudflare R2 remain the intellectual property of HoloGrounds.
