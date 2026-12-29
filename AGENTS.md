# AGENTS.md — AIDE assistant scope

Read this first. AIDE is Matty's local-first, ADHD-friendly project hub
(Adaptive Intelligence for Daily Efficiency in workspace). Tauri 2 + Rust +
plain TS/Vite. Working Colony Drift version first, private; portable/
open-source is M6, last. Colony Drift is a config, never hardcoded core;
FRANK config is the generality proof.

## Standard folder (every AIDE project)
- `TODO.md` — current state, checkboxes. Source of truth for Now/Next.
- `AGENTS.md` — assistant scope/rules (this file's role).
- `milestones/M0.md` … `M{n}.md` — per-milestone scope + acceptance.
- Source files stay source of truth; AIDE edits in place with backups.
  No database copy of project content.

## Assistant rules
- Matty steers: idea/spec/question is not a go-ahead. Confirm
  discuss-first vs implement-then-review before provisioning.
- Short replies for work; copy-paste snippets over explanation.
- Verify, don't fabricate. Label proposals. State untested/uncommitted plainly.
- Git/GitHub only on Matty's explicit request. No commit/push unasked.
- `.txt` suffix = unrun/unreviewed marker; Matty renames launchers himself.
- New filenames for updated art (chat cache). Show work before committing.

## Safety invariants (never weaken)
- Whitelist roots only; every path re-checked in Rust per command,
  including symlink/`..` escape. No generic exec/read command.
- Actions are argv arrays, never shell strings. No shell window.
- Deploy: newer-only + confirm + dry-run first (schema-enforced in v1).
- Never overwrite; recoverable trash; backups before edits; undo.
- Git read-only (status/diff/log). Local-first, no telemetry, no accounts.
- Config author is trusted; config is code-adjacent — say so plainly.

## ADHD / UI invariants
- Zebra alternating row backgrounds on all lists (accessibility, default on;
  config may disable, core may not remove). ≥4.5:1 text, hover/selected/
  drag-over distinct.
- One clear NEXT, visible state, human labels only (no pid/epoch/JSON internals).
- No streaks, no shame copy. Done/Skip persistent with backup.
- Quick capture low-friction; session timer; notifications seed-on-first-run.

## Build / test
```powershell
$env:Path += ";$env:USERPROFILE\.cargo\bin"
cd C:\srv\workspace\AIDE
npm test
cargo test --manifest-path src-tauri\Cargo.toml
npm run build
npm run tauri dev
```
Or rename `test.cmd.txt`/`run.cmd.txt` to `.cmd` and double-click.
Prerequisites: Node 20+, Rust via rustup, MSVC C++ Build Tools, WebView2.

## Milestones
M0 design (done) → M1 shell (done) → M2 standard folder/Done/Skip/capture/
snippets → M3 files/markdown → M4 Colony working version → M5 deploy/
actions/notifications → M6 packaging/open-source. Detail: `milestones/`.
