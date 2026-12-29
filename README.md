# AIDE

Adaptive Intelligence for Daily Efficiency in workspace — local-first, ADHD-friendly project hub. Now/Next, capture, snippets, file tabs. Tauri.

Status: **M5 implemented, PC verify pending** (standard folder, Done/Skip/capture/snippets, files/markdown/modal+split, Colony config, actions/deploy/notifications, logo header). Design: `docs/M0-design.md`. Private working version first; portable/open-source later.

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

Project configs are TOML in `configs/` during development, or set `AIDE_CONFIG_DIR` to a folder of `.toml` files. Local configs are gitignored (personal paths/hosts); copy the tracked sanitized template `configs/example.toml` to `configs/<your-project>.toml` and edit it. Schema + validation rules: `docs/M0-design.md` §2. Invalid configs load degraded with named errors; missing paths warn, never crash.

## Milestones

M0 design ✓ · M1 shell+validator · M2 checklist/snippets · M3 file tabs/zebra/markdown · M4 Colony working version · M5 actions/deploy/notifications (implemented, PC verify pending) · M6 portable/open-source later.

Deploy note: `ssh_key` in config is a path handed to system ssh/scp (`-i`, BatchMode); AIDE never reads or stores credentials. Deploy target host must resolve via `~/.ssh/config`.
