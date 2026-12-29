# AIDE

Adaptive Intelligence for Daily Efficiency in workspace — local-first, ADHD-friendly project hub. Now/Next, capture, snippets, file tabs. Tauri.

Status: **M1 shell** (config validator + project picker + Now/Next placeholder + zebra list demo). Design: `docs/M0-design.md`. Private working version first; portable/open-source later.

## Prerequisites (Windows)

- Node 20+ (`node --version`)
- Rust stable via rustup (`rustc --version`, `cargo --version`) — https://rustup.rs
- Microsoft C++ Build Tools (MSVC) — rustup prompts / Visual Studio installer "Desktop development with C++"
- WebView2 runtime (present on Windows 11)

## Run

```powershell
cd C:\srv\workspace\AIDE
npm install
npm run tauri dev
```

Browser-only preview (demo data, no Tauri): `npm run dev` → http://localhost:1420

Tests (TS logic mirror): `npm test`
Rust validator/whitelist tests: `cd src-tauri; cargo test`

## Config

Project configs are TOML in `configs/` during development (`colony-drift.toml`, `frank.toml`), or set `AIDE_CONFIG_DIR` to a folder of `.toml` files. Schema + validation rules: `docs/M0-design.md` §2. Invalid configs load degraded with named errors; missing paths warn, never crash.

## Milestones

M0 design ✓ · M1 shell+validator (this) · M2 checklist/snippets · M3 file tabs/zebra/markdown · M4 Colony working version · M5 actions/deploy/notifications · portable later.
