# Contributing to AIDE

AIDE is private while the working version proves out. This file is the
open-source prep so the rules are written down before strangers arrive.

## Ground rules

- **Scope discipline.** One NEXT at a time. Every milestone file
  (`context/milestones/M{n}.md`) has Scope / Acceptance / Out of scope — work
  outside scope needs a milestone change first, not a drive-by PR.
- **Local-first.** No accounts, no telemetry, no network calls except
  config-defined deploy (ssh/scp) and actions the user wrote.
- **Safety invariants are not negotiable** (see `AGENTS.md` +
  `SECURITY.md`): whitelist roots re-checked per Rust command, argv-only
  actions (no shell strings, no generic exec/read command), deploy
  newer-only + confirm + dry-run-first, never overwrite, recoverable
  trash, backups before edits, git read-only.
- **ADHD/UI invariants:** zebra rows on all lists (default on), ≥4.5:1
  text contrast, one clear NEXT, human labels only (no pid/epoch/JSON
  internals in UI), no streaks/shame copy.
- **Projects are config, never hardcoded core.** If it only works for
  one project, it belongs in that project's TOML, not in Rust/TS.

## Dev setup (Windows)

Node 20+, Rust via rustup, MSVC C++ Build Tools, WebView2.

```powershell
npm install
npm run tauri dev        # or rename run.cmd.txt -> run.cmd
npm test                 # TS logic tests
cargo test --manifest-path src-tauri\Cargo.toml
npm run tauri build      # NSIS + MSI (or build.cmd)
```

Personal project configs live in `configs/*.toml` (gitignored) or
`%APPDATA%\AIDE\configs\`; start from `configs/example.toml`. Never
commit personal paths, hosts, or key locations.

## Changes

- Keep diffs scoped to one milestone item; update `TODO.md` and the
  milestone file in the same change, checking only what is verified.
- New Rust commands must be typed and name-resolved against config —
  the UI never sends raw argv or arbitrary paths.
- Add/extend tests: TS logic mirror in `tests/`, Rust unit tests beside
  the code. State plainly what was not compiled/run.
- Version lives in three places and must match: `package.json`,
  `src-tauri/Cargo.toml`, `src-tauri/tauri.conf.json`. Note user-visible
  changes in `CHANGELOG.md`.
- `.txt` suffix on launchers (`run.cmd.txt` etc.) is an
  unrun/unreviewed marker convention — keep it.
