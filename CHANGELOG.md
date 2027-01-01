# Changelog

All notable changes to AIDE. Version in `package.json`,
`src-tauri/Cargo.toml`, and `src-tauri/tauri.conf.json` must match.

## [Unreleased]

- M14 — Split the TypeScript frontend into six tab modules, shared components, services and styles. Centralized navigation, state and keyboard shortcuts while keeping the existing theme and storage formats.
- Closing a preview returns keyboard focus to its source when available. Switching projects or folders discards late file listings and thumbnails from the previous location.

## [0.1.2] — 2026-12-30

- M13 — New projects use AIDE/TODO.md for tasks and Quick Capture. Adding an existing project opens a checklist review, also available under Settings → Choose checklist. Compare both files, select a destination and optionally import tasks after resolving conflicting checkmarks. Milestones remain separate in context/milestones/.

- M12 — Quick Capture defaults to Task. Enter saves to TODO.md or opens a prefilled Note, Snippet or Outgoing handoff editor. Capture text stays available after cancellation or save errors.
- Notes save as new Markdown files under the project drafts folder. Snippets default to the active project. Captured handoffs have a separate local draft, require a title and Markdown, and support optional attachments.

- Housekeeping now has the same ⋯ menu as Actions. Edit opens the saved source folder, pattern and destination. Delete removes the rule after confirmation and leaves files in place.

- Each action has a three-dot menu with Edit and Delete. Edit opens the saved settings and preserves pins when renamed. Delete asks for confirmation and keeps existing logs. Both operations back up the project TOML.

- M11 — Favourite snippets, view the ten most recently copied snippets and copy directly from the list. Search and scope are saved per project. Insert project or global snippets at the selection in Markdown editors and replies.
- Pin actions per project. Action rows show running state, the last session result and direct links to failure logs. Duplicate starts are blocked while running. Deployment readiness follows the latest dry-run or deployment.

- M10 — Files supports filename search in the current folder, clickable breadcrumbs, project pins and the ten most recently previewed files.
- Shared groups reply links under originals and provides links back from replies. Folder filters show unread Incoming items, saved drafts and replied messages.
- Choose + Task in Files or Shared to capture a linked task in TODO.md. Select TODO.md in the milestone picker to open it. Missing documents leave the task intact.

- M9 adds project-specific Focus mode with visible NOW, expandable NEXT, Done, Skip and Ctrl+K capture. Quiet job alerts in Notifications keeps completed jobs available for later review.
- Where I left off saves a local note per project and shows it on return. Workspace tabs remember their positions independently.

- M8 checklist opens on unfinished tasks with remaining count, section headings, search, Completed and All views, and a NEXT marker. Filters and scroll are saved per project and checklist.
- Drag tasks within a section or use the task menu to move, edit, make next, defer or remove. Undo restores the most recent checklist change in this session. Moves keep indented notes and subtasks together.

- Shared now lets you reply beside the original in Incoming or Incoming · Read.
  Replies are numbered Markdown files in Outgoing. After saving, choose
  Leave in Incoming or Mark as read. Approval stays separate.
- Incoming shows a count of files awaiting review. Draft and Replied labels
  identify work in progress and saved replies. Open a linked reply directly
  from the original. Selected rows and keyboard focus have distinct markers.
- New handoffs and replies save title, Markdown and attachment names locally.
  Reattach or remove pending files before submitting a recovered draft.
- AIDE remembers the last tab, folder, selected file, reading position,
  Quick Capture text and expanded task details per project. Local file edits
  can be recovered, with a comparison if the saved file changed.
- Background job and notification updates no longer rebuild the workspace.

## [0.1.1] — 2026-12-29

### M7 — Interface and project workflows

- AIDE remembers the last selected project between sessions and falls back
  to the first valid project if the saved selection is unavailable.

- Shared now asks for approval in a dialog showing the filename and destination.

- Add existing project reviews matching workspace files and folders. Keep
  originals in place or rename them before creating fresh replacements.
  New project accepts an empty folder or a new path.
- Add milestones replaces the empty milestone picker. Each notification
  has its own dismiss button.
- Outgoing Markdown briefs support Attach file and SEE:[filename] references.
  Mark as read offers to move referenced files alongside the brief.
- Markdown Source highlights syntax. Render supports inline editing and
  formatting. Both views share a draft and use the existing backup on save.

- New project lets you browse or enter a folder, review the standard layout
  and edit PROJECT.md before registration. The GitHub README stays separate.
  Setup includes a copyable first-session prompt and preserves existing files.
  New milestones live in context/milestones/ with legacy paths supported.

- Settings now groups project tools beside appearance and keyboard shortcuts.
  About keeps its full text on one background. Add folder shows guidance
  for the selected create or link action.

- Actions displays project commands beside session jobs and logs. Deployment
  targets remain visible with Dry-run and Deploy. Narrow windows stack the panes.
- Add action and Add housekeeping save validated entries to the selected
  project TOML with a backup. Saving leaves the new job idle. Housekeeping
  shows the move before saving and enables confirmation and Undo.

- Shared uses a folder sidebar, alternating file rows and a side preview.
  Drop files on the Outgoing list to copy them without replacing originals.
  New handoff saves a Markdown file using the required title and body.
  Optional attachments can be dropped or browsed and are copied alongside
  the brief. Duplicate names require a new filename or cancellation.

- Snippets keeps Checklist row striping on selection. AGENTS.md opens
  directly from Settings. Ctrl+4 through Ctrl+6 select Shared, Actions and Settings.

- Documented suggested .gitignore rules and added a one-time Add or Skip
  prompt for configured Git projects missing local workspace rules.

- Added Clear to Notifications to dismiss all read and unread entries and reset the badge.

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

### M6 — Packaging and open-source preparation (private)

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
