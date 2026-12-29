# Changelog

All notable changes to AIDE. Version in `package.json`,
`src-tauri/Cargo.toml`, and `src-tauri/tauri.conf.json` must match.

## [Unreleased] — M6 packaging / open-source prep (private)

- Tauri bundle active: NSIS (per-user) + MSI targets, full icon set
  (32/128/128@2x/icon.png/icon.ico), product metadata.
- `build.cmd.txt` launcher: kills running AIDE, tests, `tauri build`,
  lists installers.
- First-run config fallback: installed builds create
  `%APPDATA%\AIDE\configs\` and seed `example.toml` (never overwrites);
  APPDATA configs with projects win over dev-tree `configs/`.
- README install/standard-folder/config docs + screenshots placeholder;
  `CONTRIBUTING.md`, `SECURITY.md`, this changelog, MIT `LICENSE`.

## [0.1.0] — 2026-12-29

First working version, built in a day, private.

- M0: design spec (TOML config schema, whitelist, deploy enforcement,
  standard folder `TODO.md`/`AGENTS.md`/`milestones/M{n}.md`).
- M1: Tauri 2 + Rust + plain TS shell, project picker, session timer,
  Now/Next strip, zebra rows, config validator.
- M2: standard-folder wiring, milestone picker, Done/Skip persistent
  with backup, quick capture, snippet saver.
- M3: file tabs, markdown render/source/edit, modal + split preview,
  drag between tabs, context menu, archive/trash with Undo, lighter
  input bars.
- M4: Colony Drift standard folder (M1–M19) + config, image preview /
  contact sheets, subfolder browsing.
- M5: logo header, Actions tab (argv-only jobs, human log names),
  LoreCodex deploy dry-run-first/newer-only, housekeeping with Undo,
  notifications bell.
