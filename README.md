# AIDE

![AIDE logo](assets/logo.png)

**Adaptive Intelligence for Daily Efficiency in workspace** — a local-first,
ADHD-friendly project hub. One clear NEXT, visible state, low-friction
capture. No accounts, no telemetry, no streaks, no shame.

Status: **0.1.0, private working version — M0–M6 done** (design, shell,
standard folder, files/modal, Colony Drift working version,
actions/deploy/notifications, packaging). Installers built and verified
on Matty's PC 2026-12-29. Not yet a public release.

## What it does

- **Now/Next strip** pinned on top: what's running, the single next
  checklist item, **Done** / **Skip** (persistent, backed up, no shame).
- **Quick capture** straight into your project's `TODO.md`.
- **Tabs under the NOW bar**: Checklist · Files · Snippets · AGENTS ·
  Shared · Actions. One panel at a time — less noise.
- **Files**: zebra-row lists (alternating backgrounds, accessibility
  default), image contact sheets, subfolder browsing, markdown
  render/source/edit in a modal or horizontal split view, drag between
  tabs, right-click copy path/name/contents, rename, archive/trash with
  Undo. Never overwrites.
- **Shared**: `incoming/` · `outgoing/` · `archive/` exchange folder for
  working with an assistant/agent; confirm-move or drag, never overwrite.
- **Snippets**: global store, search/copy, project tags.
- **Actions**: config-defined buttons run as argv arrays (never shell
  strings) with human-named logs. **Deploy** is dry-run-first,
  newer-only, confirm-gated. Housekeeping moves with Undo.
- **Notifications**: bell for watched-folder changes and finished jobs;
  seeds on first run so you don't get flooded.

## The standard folder

AIDE reads plain files in your project — no database copy of your content:

```
my-project/
  TODO.md            # current state + checkboxes (Now/Next source)
  AGENTS.md          # assistant scope/rules (optional, previewed in-app)
  INSTRUCTIONS.md    # team conventions
  incoming/          # new items for Matty
    read/            # seen, pending decision
  outgoing/          # briefs and feedback for recipients
    read/            # acknowledged by recipient
  context/           # reference material and project plans
    milestones/      # M0.md through M{n}.md, scope and acceptance criteria
  skills/            # reusable workflows, templates and checklists
  drafts/            # work in progress
  approved/          # versions Matty accepted
  archive/           # completed or superseded work
```

Use Settings → Set up project folders to create missing folders and starter
files. The documented location for milestones is context/milestones/.
The current app still uses skills/milestones/ and falls back to milestones/
when that folder is absent. Setup can move legacy milestones to skills/milestones/.
Existing [shared] settings override the project exchange location. Omit
[shared] to use the project root. No exchange files are migrated automatically.

In Shared, opening a file leaves it in place. Use Mark as read to acknowledge
it, Approve to accept a version, or Archive to close it. Only Matty approves.
Use a new filename for each revision. See INSTRUCTIONS.md for the workflow.

### Suggested .gitignore for AIDE projects

On startup AIDE checks configured Git roots for missing local workspace
rules. Add appends the missing entries, creating .gitignore if needed.
Skip leaves it untouched. AIDE remembers either choice locally per project.
Already tracked files stay tracked. Keep INSTRUCTIONS.md public when it
contains contributor guidance. Review these suggestions if you share tasks
or assistant instructions with your team.

```gitignore
*.bak
*.bak-*
/AGENTS.md
/TODO.md
/context/
/skills/
/incoming/
/outgoing/
/drafts/
/approved/
/archive/
/milestones/
```

Checklist items are ordinary markdown: `- [ ] todo`, `- [x] done`
(`- []` also accepted). Done/Skip edit the file in place with a `.bak`
backup and atomic write. Browse other milestones read-only from the
picker; only the current milestone is editable via Done/Skip.

## Install (Windows)

Packaged installers are produced locally by `build.cmd` (see Build
below) — **local build output, not a download link**. Verified build
2026-12-29 (BUILD PASS, 2 bundles):

- NSIS: `src-tauri/target/release/bundle/nsis/AIDE_0.1.0_x64-setup.exe`
  — **2.70 MiB**, per-user install (no admin), downloads the WebView2
  bootstrapper if needed.
- MSI: `src-tauri/target/release/bundle/msi/AIDE_0.1.0_x64_en-US.msi`
  — **3.86 MiB**.

### First run / config

On first run of an installed build, AIDE creates
`%APPDATA%\AIDE\configs\` and seeds `example.toml` there. Copy it to
`%APPDATA%\AIDE\configs\<your-project>.toml`, edit the paths, restart
AIDE. App state (snippets, logs, archive/trash, notifications) lives in
`%APPDATA%\AIDE\`.

Config resolution order: `AIDE_CONFIG_DIR` env var →
`%APPDATA%\AIDE\configs\` (when it holds project configs) → dev-tree
`configs/` → `%APPDATA%\AIDE\configs\` (first-run fallback).
`AIDE_DATA_DIR` overrides the state dir. Personal configs are gitignored;
`configs/example.toml` is the tracked sanitized template.

> **Config is code-adjacent.** Actions run the argv arrays you write, and
> every path must sit inside the project's `root`/`extra_roots`
> whitelist — AIDE re-checks that in Rust on every command, including
> symlink/`..` escapes. Only use configs you trust. Deploy `ssh_key` is
> a path handed to system ssh/scp; AIDE never reads or stores
> credentials. See `SECURITY.md`.

## Run from source

Prerequisites: Node 20+, Rust stable via [rustup](https://rustup.rs),
Microsoft C++ Build Tools (MSVC), WebView2 (present on Windows 11).

```powershell
cd C:\path\to\AIDE
npm install
npm run tauri dev
```

Or rename `run.cmd.txt` → `run.cmd` and double-click (it puts cargo on
PATH). Browser-only demo preview: `npm run dev` → http://localhost:1420

## Test / build

```powershell
npm test                                   # TS logic mirror tests
cargo test --manifest-path src-tauri\Cargo.toml
npm run build                              # tsc + vite
npm run tauri build                        # NSIS + MSI installers
```

Or rename `test.cmd.txt` / `build.cmd.txt` to `.cmd`. First
`tauri build` downloads NSIS/WiX bundler tooling. If the build fails
with "Access is denied" on `aide.exe`, an old AIDE is still running:
`taskkill /IM aide.exe /F`.

## Milestones

M0 design ✓ · M1 shell+validator ✓ · M2 standard folder/Done/Skip/
capture/snippets ✓ · M3 files/markdown/modal+split ✓ · M4 Colony Drift
working version ✓ · M5 actions/deploy/notifications ✓ · M6 packaging/
open-source prep ✓ (private; installers built). Local project notes are excluded from the public checkout.

## License

MIT — see `LICENSE`. Private for now; public release is a later,
explicit decision.
