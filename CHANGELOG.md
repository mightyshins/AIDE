# Changelog

All notable changes to AIDE. Version in `package.json`,
`src-tauri/Cargo.toml`, and `src-tauri/tauri.conf.json` must match.

## [Unreleased] — M7 polish

- Documented context/milestones/ for project plans and skills/ for reusable
  workflows. Both directories are local-only.
- AIDE still reads skills/milestones/. Older projects still
  load root milestones until migrated. Settings can create the standard
  project layout and missing starter files.
- Shared defaults to the project root. Explicit shared roots still work.
  Opening a file leaves it in place. Mark as read moves it into the
  corresponding incoming/read or outgoing/read folder. Approve and Archive
  move files to approved/ and archive/ with confirmation and Undo.
- Snippets now shows a searchable list beside a larger preview. Search,
  selection and list position survive tab changes. Copy briefly shows a
  checkmark. New snippet and Edit open the form on demand. Delete moves
  into More with confirmation.
- Choose Global or the current project when creating or editing a snippet.
  Existing project labels determine visibility. Filter by project, global
  or both.

- Moved NOW to the header and placed Done and Skip side by side. Long tasks
  show a shorter heading with the full text under Details.
- Files now shows folders on the left, a file list with Name and Size columns
  in the middle, and a collapsible preview on the right. Single-click a file
  to preview it or double-click to open a modal. Closing the modal restores
  the previous pane layout.

- Checklist layout: Done and Skip sit side by side. The task list scrolls
  independently, with aligned checkbox markers and a footer showing total,
  done, remaining and the app version.

- Snippets: Edit button (loads into form, Update/Cancel, preserves
  id/project); delete removes from UI + store; seed suggestions are
  seed-once-ever (marker file) so deleted seeds never return.

- Settings tab: theme (system/dark/light, forced both ways) and
  density (comfortable/compact), persisted; About/version.
- Keyboard shortcuts: Ctrl+1…7 tabs, Ctrl+K capture, Alt+D/S
  Done/Skip, Ctrl+, / ? Settings, Alt+Ctrl+R refresh.
- Empty states with a next action, loading spinner + aria-live,
  kind-coloured toasts (errors stay until dismissed).

## [Unreleased] — M6 packaging / open-source prep (private)

- Moved NOW to the header and placed Done and Skip side by side. Long tasks
  show a shorter heading with the full text under Details.
- Files now shows folders on the left, a file list with Name and Size columns
  in the middle, and a collapsible preview on the right. Single-click a file
  to preview it or double-click to open a modal. Closing the modal restores
  the previous pane layout.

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
