# Changelog

## v0.5.3 — Clean Chromium Manifest (2026-12-25)

- **Chromium package now uses a Chrome-clean manifest** — `package-chromium.sh` stages
  the extension and rewrites `manifest.json` for Chromium: removes Firefox-only keys
  (`browser_specific_settings`, `license`) and uses `background.service_worker` only
  (no `background.scripts`)
- Fixes the Chromium `chrome://extensions` warnings: MV2-looking `background.scripts`
  and unrecognized manifest keys (`license`, `browser_specific_settings`)
- The repo `manifest.json` stays unchanged for Firefox/AMO signing; the Chromium
  manifest is generated only inside the store/upload ZIP
- Runtime code is identical to v0.5.2 — packaging-only release, no functional changes

## v0.5.2 — Clean Packaging (2026-12-21)

Same code as v0.5.1, re-packaged with a clean Firefox XPI.

- v0.5.1's XPI accidentally bundled local repo material (Chrome Web Store
  screenshots/promo assets, `CHROME-WEB-STORE-LISTING.md`, the README banner) —
  it was 3.0 MB instead of ~56 KB and was only briefly public on AMO
- v0.5.2 ships the identical runtime code with the XPI limited to the extension,
  README, CHANGELOG, PRIVACY and LICENSE
- v0.5.1 has no GitHub/Forgejo release; v0.5.2 is the release for the
  robustness work below

## v0.5.1 — Robustness & Reliability (2026-12-21)

Hardening pass ahead of the Chrome Web Store listing — no visual changes.

- **Background / service worker** — config and URL normalization (trim whitespace,
  strip trailing slashes, only `http://`/`https://`, whitelist themes/sort options,
  clamp refresh interval); 15 s request timeout via `AbortController`; clear error
  messages for 401 (one retry with fresh stored config), 403 (no retry, permission
  hints), other HTTP statuses, invalid JSON, network failures and timeouts; safe
  error-body parsing for non-JSON responses
- **New `testConnection` action** — tests an unsaved form config without writing it
  to storage; `getBackupStorages` accepts an optional config override; explicit
  configs never fall back to stored credentials on 401
- **Input validation** — validates node, guest type, VMID, power command, snapshot
  name, backup list and storage; URL-encodes node names in all API paths
- **Options page** — "Test connection" no longer saves the config; normalized URL
  is written back on save; old origin permission is revoked when the PVE URL moves;
  buttons always recover after errors; stale status timers can no longer clear
  newer messages
- **Popup** — load coalescing prevents overlapping refreshes and auto-refresh
  pauses during confirmation dialogs and running actions; confirm dialog supports
  Escape (cancels) and focuses Cancel; backup footer button no longer keeps its
  loading state after success; guards for missing/invalid background responses
- **Packaging** — `package-chromium.sh` now accepts an optional output path
- Verified with unit harnesses and live Chromium 156 headless E2E tests against a
  mock Proxmox VE API (401/403/500, invalid JSON, 15 s timeout, load coalescing,
  Escape confirm, shutdown, backup button reset, test-without-save, save
  normalization)

## v0.5.0 — Chromium Support (2026-12-21)

- **Chromium/Chrome compatibility** — the extension now also loads and runs in
  Chromium-based browsers (Chrome, Chromium, Brave, Edge) from the same codebase
- Cross-browser API namespace: `const ext = globalThis.browser ?? globalThis.chrome`
  in `background.js`, `popup.js` and `options.js` (works on Firefox, older Chromium
  with `chrome` only, and newer Chromium with the `browser` alias)
- `manifest.json`: `background` now declares both `scripts` (Firefox) and
  `service_worker` (Chromium); each browser ignores the other's key
- Added `package-chromium.sh` to build a Chrome Web Store upload ZIP with runtime
  files only (`web-ext-artifacts/quickactions-for-proxmox-chromium-<version>.zip`)
- Verified in Chromium 156: service worker starts, popup/options render, message
  round-trips (`getConfig`/`saveConfig`/`getResources`) and host-permission patterns
  (including port, e.g. `https://host:8006/*`) work
- Firefox: same code, v0.5.0 appeared on the AMO listed channel
- Not yet listed on the Chrome Web Store — install via *Load unpacked* for now

## v0.4.0 — Host System Monitor (2026-11-08)

- **Host system monitor** — the PVE node itself now appears at the top of the
  popup: CPU load, RAM usage, CPU package temperature (°C) and rootfs disk
  usage, live on auto-refresh. Display only — no power buttons, no backup
  checkbox (host control may come in a later version)
- **2×2 bar layout** — the four host metrics are arranged in two rows of two
  bars each, matching the guest entries' visual language
- **CPU temperature from `lm-sensors`** (via `/nodes/{node}/status` →
  `sensorsOutput`): prefers `Package id 0`/`Tctl`/`Tdie` on coretemp/k10temp/
  zenpower chips, traffic-light colors (green < 60 °C, yellow < 75 °C, red
  above), N/A if no CPU sensor is available
- **Disk usage with context** — one decimal place below 1% (a rootfs that is
  0.5% full no longer rounds to a useless "0%"), absolute values
  (used / total) as tooltip on the DISK bar
- **Multi-node clusters** — one host entry per node; offline nodes show N/A
  bars; a failed per-node status call degrades gracefully to partial data
- New server-rack icon distinguishes the host from the guests; PVE version
  as tooltip on the host name, uptime in the meta line
- Updated all 9 theme screenshots (host entry included)

> **Note:** v0.3.2 and v0.3.3 were unlisted release candidates of this feature
> line with identical code paths — not part of the store release history.

## v0.3.0 — Public AMO Release (2026-09-19)

- **Published on the Firefox Add-ons (AMO) store** as a listed add-on — approved 2026-09-22.
  Store page: <https://addons.mozilla.org/firefox/addon/52707fd186ef4ffdb449/>
- **Theme pack — 6 new themes:** OLED (True Black), Dracula, Catppuccin Mocha, Tokyo Night, Solarized Dark and Monochrome — that's 9 themes total (Dark, Light, Nord + the six above), all switchable in the settings
- **Uptime in the guest list** — running guests show their uptime compactly in the meta line (e.g. `lxc 100 · ↑ 37d 12h`), updated live on auto-refresh
- **Overload indicator** — CPU/RAM bars turn red when usage exceeds 100% (e.g. a VM ballooning past its assigned RAM limit); bar width is clamped, the text still shows the real value
- Added `amo-metadata.json` (license + category) and `.web-extignore` for the listed submission
- Apache-2.0

> **Note:** v0.3.1 is an unlisted self-distribution build with code identical to v0.3.0 — it is not part of the store release.

## v0.2.8 (2026-09-19)

- **Uptime at a glance** — running guests show uptime in the meta line, stopped guests show type/ID only
- Uptime updates live on auto-refresh
- Updated all theme screenshots

## v0.2.7 (2026-09-19)

- **Overload indicator** — bars turn red above 100%, bar width clamped to the track
- Fixed Nord theme screenshot (no stale error banner, guest list identical across theme screenshots)
- Screenshot mock harness added to the repo for reproducible theme screenshots

## v0.2.6 (2026-09-14)

- **Nord theme** — polar-night + frost palette as third selectable theme (Dark, Light, Nord)
- Nord screenshot added to the README

## v0.2.5 — Initial Release (2026-09-10)

First public-ready release (unlisted self-distribution):

- **Live overview** — all guests of your Proxmox cluster with status, uptime, CPU and RAM usage
- **Power actions** — start, reboot and shutdown directly from the popup (with confirmation dialog)
- **Snapshots** — one click with automatic naming (`qa-YYYYMMDD-HHMMSS`)
- **Backups (vzdump)** — select guests via checkbox, backup to your configured storage, grouped per node
- **Auto-refresh** — configurable 5–60s or disabled, updates values in-place without flicker
- **Dark & Light theme** — Proxmox brand colors, switchable in settings
- **Flexible sorting** — alphabetically, by ID or by status, running guests first (optional)
- **Cluster support** — multi-node environments
