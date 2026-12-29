# AIDE M0 — Detailed Design Spec

Status: design only, no code. 2026-12-29.
Base: `AIDE-design.md`. AIDE = Adaptive Intelligence for Daily Efficiency in workspace.
Decision locked for M0: **working Colony Drift version first** (usable daily, on Matty's PC, private), portable/open-source packaging later (M6 in base design). Nothing in M0–M5 may assume a public user; nothing may hardcode Colony Drift into core either — Colony is a config, FRANK is the proof config.

---

## 1. Goals and non-goals

### Goals (working version)
1. One window replaces the scramble: Now/Next, checklist, ArtPool, LoreCodex, snippets, capture, session timer.
2. Every FRANK-hub-proven pattern available to Colony Drift via config, not copy-paste code.
3. Source files stay source of truth (checklist markdown, lore pages, art files). AIDE edits them in place with backups; no database copy of project content.
4. ADHD-optimal by default: visible state, one clear next action, low friction, no shame, zebra-striped file lists (see §7).

### Non-goals (until portable phase)
- No installer polish, auto-update, macOS/Linux builds, plugin system, accounts, telemetry, cloud sync.
- No AI/agent features. AIDE is a workspace, not a chatbot.
- No git write operations, ever (status/diff/log read-only).
- No shell window / arbitrary commands. Named actions only.
- FRANK does not migrate in M0–M5; its config exists to prove generality on paper + validator.

---

## 2. Config schema (TOML, finalized for M0)

One file per project: `%APPDATA%\AIDE\projects\<slug>.toml` (working version may also load from repo `configs/` during development; see §5).
Format: TOML. Reasons: human-editable, comments allowed, no trailing-comma pain, Rust `toml`+`serde` mature. JSON rejected (no comments — Matty edits these by hand).

### 2.1 Schema reference

```toml
schema_version = 1            # required, integer; app refuses unknown major versions

[project]
name = "Colony Drift"         # required, display name
slug = "colony-drift"         # required, [a-z0-9-], used in state paths
root = "C:\\srv\\workspace\\Colony Drift"   # required, must exist at load (warn, don't crash, if missing)
accent = "#3b82f6"            # optional UI accent (blue default)
logo = "ArtPool\\authority\\logo.png"       # optional, relative to root, whitelist-checked

# Whitelist: every path AIDE may touch. root is implicit.
# Extra roots must be declared explicitly; nothing outside root+extra_roots is reachable.
extra_roots = [
  "C:\\srv\\shared",          # example only if wanted
]

[[tabs]]
name = "ArtPool outgoing"     # required, unique per project
path = "ArtPool\\outgoing"    # required, relative to root OR absolute under a whitelist root
kind = "images"               # files | markdown | images | checklist | log
readonly = false              # optional, default false; readonly tabs: no drag-in, no edit, no context-menu mutations
sort = "mtime_desc"           # name | mtime_desc | mtime_asc | size_desc
watch = true                  # optional; watched tabs feed notifications (new file events)

[checklist]
# Either single file, or milestone set (see §6). Both forms valid; milestone form wins if present.
path = "docs\\checklists\\m6-acceptance-checklist.md"
capture_section = "Runs left" # optional heading quick-capture appends under; default: end of file

[checklist.milestones]
pattern = "docs\\checklists\\m{n}-acceptance-checklist.md"  # {n} = milestone number
range = [1, 19]
current = 6
titles_file = "docs\\roadmap.md"  # optional; milestone titles parsed from headings if present

[[now_sources]]               # what NOW strip derives from; see §4.3
kind = "process"              # process | manifest | log_freshness | manual_pin
match = "Unity.exe"           # process name / manifest glob / log path, per kind
label = "Unity"

[[actions]]
name = "Git status"           # required, unique
command = ["git", "status", "--short"]  # required, argv array — never a shell string
cwd = "."                     # optional, relative to root, whitelist-checked
confirm = false               # optional; true => confirm dialog naming the command
readonly = true               # optional; readonly actions get no confirm by default, others confirm by default
log = true                    # optional, default true; human-named log in app logs dir
timeout_minutes = 0           # optional; 0 = no timeout

[[deploy]]
name = "LoreCodex → dagon"
source = "LoreCodex"          # relative to root
target = "dagon:/usr/share/nginx/html/cd-lore"  # ssh host alias:path; host must exist in user's ssh config
newer_only = true             # required true in v1; false is a schema error until server-delete design exists
confirm = true                # required true in v1
dry_run_first = true          # required true in v1
exclude = ["*.bak-*", ".git/**"]

[[housekeeping]]
name = "Move read reviews D → C"
kind = "move_glob"            # v1 kinds: move_glob only
source_glob = "D:\\AI\\codex-reviews\\read\\*.md"
dest = "C:\\srv\\tools\\ai-scrape\\codex-reviews\\read"
confirm = true
undo = true

[snippets]
scope = "global"              # global | project; default global with project tag auto-added
seed = []                     # optional seed snippets, only applied when store empty+unseeded

[ui]
zebra_rows = true             # default true; accessibility, see §7 — config may disable, core may not remove
density = "comfortable"       # comfortable | compact
theme = "dark"                # dark | light | system
```

### 2.2 Validation rules (validator is an M0/M1 deliverable)
- Unknown keys: warn, don't fail (forward compatibility). Unknown `schema_version` major: fail with clear message.
- Every path resolves (after `..` normalization) inside `root` or `extra_roots`; otherwise config load fails naming the offending key. Deploy targets and housekeeping source/dest are the only sanctioned outside-root paths, and each must be declared in its own section (they extend the whitelist for exactly that operation, nothing else).
- `command` must be a non-empty argv array of strings; shell metacharacters are literal arguments, never interpreted.
- Duplicate tab/action names: fail.
- `newer_only=false` or `confirm=false` on deploy: schema error in v1.
- Missing root/checklist/tab path at load: project loads degraded with visible warning badge, not a crash (drive unplugged, folder renamed).

### 2.3 Example: Colony Drift (working-version target)

```toml
schema_version = 1

[project]
name = "Colony Drift"
slug = "colony-drift"
root = "C:\\srv\\workspace\\Colony Drift"
accent = "#3b82f6"

[[tabs]]
name = "Checklist"
path = "docs\\checklists"
kind = "checklist"

[[tabs]]
name = "ArtPool incoming"
path = "ArtPool\\incoming"
kind = "files"
watch = true

[[tabs]]
name = "ArtPool outgoing"
path = "ArtPool\\outgoing"
kind = "images"
watch = true

[[tabs]]
name = "ArtPool furniture"
path = "ArtPool\\furniture"
kind = "images"

[[tabs]]
name = "ArtPool QA"
path = "ArtPool\\qa"
kind = "images"

[[tabs]]
name = "ArtPool authority"
path = "ArtPool\\authority"
kind = "images"
readonly = true

[[tabs]]
name = "LoreCodex"
path = "LoreCodex"
kind = "markdown"

[checklist.milestones]
pattern = "docs\\checklists\\m{n}-acceptance-checklist.md"
range = [1, 19]
current = 6

[[now_sources]]
kind = "process"
match = "Unity.exe"
label = "Unity"

[[now_sources]]
kind = "manual_pin"
label = "Pinned"

[[actions]]
name = "Open Unity"
command = ["C:\\Program Files\\Unity\\Hub\\Editor\\6000.7.0f1\\Editor\\Unity.exe", "-projectPath", "ColonyDrift"]
readonly = false
confirm = false

[[actions]]
name = "Git status"
command = ["git", "status", "--short"]
readonly = true

[[actions]]
name = "Run tests"
command = ["dotnet", "test", "ColonyDrift.Tests"]
confirm = true
timeout_minutes = 30

[[deploy]]
name = "LoreCodex → dagon"
source = "LoreCodex"
target = "dagon:/usr/share/nginx/html/cd-lore"
newer_only = true
confirm = true
dry_run_first = true
exclude = ["*.bak-*"]
```

Notes: exact Unity path/checklist locations to confirm against the real tree at M4; M0 example is shape-correct, not path-verified. CI deliberately absent from actions/checklist per Matty's M6 rule.

### 2.4 Example: FRANK (proof config, paper-only until post-M4 decision)

```toml
schema_version = 1

[project]
name = "FRANK"
slug = "frank"
root = "C:\\srv\\tools\\ai-scrape"
extra_roots = ["C:\\srv\\staging\\ai", "D:\\AI", "C:\\srv\\shared"]

[[tabs]]
name = "Incoming"
path = "incoming"
kind = "files"
watch = true

[[tabs]]
name = "Provisioning"
path = "provisioning"
kind = "files"

[[tabs]]
name = "Outgoing"
path = "outgoing"
kind = "files"

[[tabs]]
name = "Reviews"
path = "D:\\AI\\codex-reviews"
kind = "markdown"
watch = true

[[tabs]]
name = "Shared scratch"
path = "C:\\srv\\shared\\scratch"
kind = "log"

[checklist]
path = "TODO.md"
capture_section = "Runs left"

[[now_sources]]
kind = "manifest"
match = "C:\\srv\\staging\\ai\\**\\manifest.json"
label = "Crawling"
# manifest last_run.status running/in-progress => NOW entry with entries + updated age;
# stale >30 min => "may have stalled" (proven FRANK hub behaviour)

[[housekeeping]]
name = "Move read reviews D → C"
kind = "move_glob"
source_glob = "D:\\AI\\codex-reviews\\read\\*.md"
dest = "C:\\srv\\tools\\ai-scrape\\codex-reviews\\read"
confirm = true
undo = true
```

Proof criterion: every live FRANK hub feature maps to a schema element above or a core module in §4; anything unmapped is either added to schema or explicitly listed as FRANK-only (QwenJen chat/RAG is FRANK-only, never AIDE core).

---

## 3. Tauri shell plan

- **Stack:** Tauri 2.x, Rust backend, WebView2 frontend (already on Windows 11). Frontend: plain TypeScript + Vite, no heavy framework for working version (hub patterns are DOM-simple; framework decision revisited only if UI state outgrows it). No Electron: binary size + Chromium duplication not worth it; hub JS patterns port, hub code does not copy wholesale.
- **Rust layer owns:** filesystem (whitelist enforcement), process spawn (actions/deploy), file watching, config parse/validate, state persistence, trash/archive moves. Frontend never touches fs directly; all access via typed Tauri commands.
- **Command surface (typed, exhaustive):** `list_projects`, `load_project`, `list_tab`, `preview_file`, `move_file`, `rename_file`, `trash_file`, `archive_file`, `undo`, `read_checklist`, `toggle_item`, `skip_item`, `capture`, `snippets_*` (crud/search/export/import), `run_action`, `deploy_dry_run`, `deploy_run`, `housekeeping_run`, `now_state`, `notifications_*`, `properties`. No generic `exec`, no generic `read_any_path`.
- **Whitelist enforcement in Rust**, re-checked on every command (frontend is untrusted input): canonicalize path, verify under root/extra_roots or declared deploy/housekeeping exception, reject `..`/symlink escape (resolve symlink target, re-check).
- **Single window**, project picker in header, session timer in header, Now/Next strip persistent under header, tabs below. Window state (size/pos/last project) persisted.
- **Dev loop:** `cargo tauri dev` against Colony config; working version runs from repo build (`cargo tauri build --no-bundle` exe) before any installer exists.
- **Prerequisites on Matty's PC (check at M1 start):** Rust toolchain (rustup, MSVC build tools), Node for Vite, WebView2 runtime (present Win11). Record exact versions in repo README when installed.

---

## 4. Core modules (extracted from hub patterns)

Each module: proven behaviour → core contract. No Colony/FRANK specifics inside.

### 4.1 `config` — parse, validate, degrade gracefully (§2.2). Hot-reload on file change with toast; invalid edit keeps last-good config running.

### 4.2 `checklist` — markdown checkbox model
- Parses `- [ ]` / `- [x]` / `- []` (FRANK TODO style) lines, preserves all other lines byte-for-byte.
- NEXT = first unchecked in current checklist. Done = tick + backup + advance. Skip = move line below next unchecked + backup; only-item skip = no-op toast. Capture = append `- [] text (captured YYYY-MM-DD HH:MM)` under capture section or EOF.
- Every write: timestamped `.bak-YYYYMMDD-HHMMSS` beside file first, atomic tmp+rename, Windows rename retry (proven need).
- Progress = checked/total for progress bar; no streaks, no dates judged.

### 4.3 `now` — derived running state
- Sources per config: `process` (name match, elapsed from process start), `manifest` (glob, `last_run.status` running + entries + mtime age, stale flag >30 min), `log_freshness` (log mtime within window), `manual_pin` (user pins "I'm doing X", stored in state).
- Merge + dedupe (action-launched process matching a process source = one entry). Empty = "Nothing running. Breathe." only when truly empty.
- Poll interval 5s process/manifest mtime; no busy loop.

### 4.4 `files` — tabs, drag, context menu
- Listing: name, size, mtime, human label for log files (`run-<name>-YYYY-MM-DD-HHMM.log` → "Run <name> · date time"; epoch-ms legacy names parsed too). **Zebra rows (§7).**
- Drag file → tab/folder: confirm dialog (source, dest), never overwrite (timestamp suffix, reported), undo toast 9s.
- Context menu: copy path / filename / contents (1 MB cap, binary refused), rename, archive (mirror under app archive root), trash (recoverable, timestamped), properties (path/size/mtime/SHA-256, hash skipped >200 MB). Readonly tabs: copy/properties only.
- `.txt` marker convention preserved generically: rename action offered for `*.cmd.txt`/`*.py.txt` → strip `.txt`, confirm labelled with destination name (FRANK-proven; harmless elsewhere).

### 4.5 `markdown` — render/source/edit
- Offline renderer (no CDN): headings, bold/italic, links (`javascript:` neutralised), code fences, tables, blockquotes, lists, checklists (toggle writes source, backup first), hr. Syntax highlighting: Python, PowerShell, cmd, JS/TS, JSON, TOML, XML, Markdown, C# (Colony).
- Edit: split live preview, save confirm, backup, `.md`/`.txt` only, 1 MB cap, never `.cmd.txt`/`.py.txt` (those are launchers, not docs).
- Copy-all button copies full file text (not rendered HTML), robust clipboard with manual-copy fallback modal (non-secure-context lesson from hub; Tauri WebView clipboard API to verify at M3, fallback kept regardless).

### 4.6 `snippets` — global store, project tag auto-added
- CRUD, search title/body/tags, one-click copy, Ctrl+Enter save, export JSON download, import merge-only (dupes/invalid skipped, counts reported, never overwrite).
- Seed only when store empty **and** unseeded flag absent; deleting all never reseeds.

### 4.7 `actions` + `deploy` + `housekeeping`
- Actions: fixed argv spawn, cwd whitelist-checked, elapsed timer, human-named log (`run-<action>-YYYY-MM-DD-HHMM.log`), finish notification, exit code shown plainly. Confirm per config/defaults (§2.1).
- Deploy: dry-run listing first (newer-only comparison by mtime+size vs server listing over ssh), explicit confirm, transfer only listed files, no server deletes v1, human log, notification. Failure mid-transfer: report transferred/failed counts, no silent partial success.
- Housekeeping `move_glob`: count first, confirm names count+paths, no-overwrite suffix, multi-file undo with precheck-all-before-moving-any (proven).

### 4.8 `notifications`
- Bell + unread badge, newest first, click marks read + opens relevant tab/file, mark-all-read.
- Events: action/deploy finished, new file in watched tab, checklist file changed externally. First run seeds existing state as read (no flood); state persisted; cap 200.
- OS toast optional later; in-app bell is v1 (hub lesson: browser Notification permission friction).

### 4.9 `undo` — token map, 10-min expiry, precheck destination unoccupied, 409-style plain error if reoccupied. Covers move/rename/archive/trash/housekeeping.

### 4.10 `ui-shell` — header (project picker, session timer, bell), Now/Next strip (Done/Skip stacked), quick capture, tab bar, preview pane, toasts, no-shame copy pack (all strings reviewed against §7 rules).

---

## 5. Data and storage layout

```
%APPDATA%\AIDE\
  projects\            colony-drift.toml, frank.toml (user-owned, hand-editable)
  state\
    window.json        size/pos/last project
    notifications.json seeded flag + entries (cap 200)
    snippets.json      global store + seeded flag (+ .bak on write)
    pins.json          manual NOW pins per project
    undo.json          not persisted across restart (session-only, by design)
  logs\                run-*.log, deploy-*.log (human names, collision suffix -2, -3)
  archive\             archived files mirrored by project slug + relative path
  trash\               <timestamp>\<project-slug>\<relative path> (recoverable, manual empty)
```

- Dev/working version: `--config-dir` flag / `AIDE_CONFIG_DIR` env override so repo `configs/` can be used before AppData setup; acceptance tests use temp dirs via same override.
- All state writes atomic tmp+rename with `.bak` of previous version; corrupt state file => rename aside `*.corrupt-<timestamp>`, start fresh, toast — never crash, never silently discard.
- Project content never copied into app data (checklists/lore/art stay in project root). Snippets/notifications are app data, exportable.
- No database. JSON/TOML files only (working version scale; revisit only on measured pain).

---

## 6. Milestone / checklist model (Colony M1–M19, current M6)

- Milestones are checklist files, one per milestone, matched by `[checklist.milestones] pattern` with `{n}`; range declares picker extent (1–19). Missing file for a milestone = picker shows it greyed "no checklist yet", browse disabled, no error.
- **Current milestone** (M6) loads by default; Now/Next/Done/Skip/capture operate on current only.
- **Browse** any other milestone read-only: rendered checklist, checkboxes disabled, banner "Browsing M<n> — read-only", one-click return to current. Browsing never changes `current`.
- **Switch current**: explicit button + confirm ("Make M7 the current milestone? Next/Done/Skip will operate on its checklist."), writes `current` back to config TOML (backup first, preserve comments/formatting via toml_edit), toast.
- Titles: from `titles_file` headings if configured (e.g. `## M6 — Survival`), else "M6". Roadmap file is read-only input; AIDE never edits it.
- Single-file `[checklist] path` form (FRANK) is the degenerate case: picker hidden, same Done/Skip/capture semantics.
- Open question carried from base design, decided at M4 against real files: if Colony checklists turn out to be sections of one roadmap file, add `pattern` alternative `section = "## M{n}"` — schema addition, not core rewrite. M0 does not guess; file-per-milestone is the working assumption because M6 checklist already exists as its own file.

---

## 7. Accessibility / ADHD UI requirements (acceptance-level, not polish)

1. **Zebra rows:** every file/list view alternates slightly lighter/darker row backgrounds so rows are trackable across the window. Applies to file tabs, snippet list, notification panel, checklist items, properties. Contrast: adjacent-row delta visible in both dark and light themes; text contrast ≥4.5:1 on both row shades; hover and selected states distinct from both zebra shades; drag-over highlight distinct from all three. `zebra_rows=false` config may disable per project; core default on.
2. **One clear NEXT:** largest text in strip, high contrast, Done/Skip stacked beside it, nothing competing.
3. **Visible state:** session timer, running elapsed, progress bar, unread badge — always rendered, never behind a menu.
4. **No shame copy:** no streaks, no "overdue", no red failure styling for skipped/unchecked; uncheck = "Back on the list, no shame"; skip = "It will come back around."
5. **Keyboard:** capture focus shortcut, Ctrl+Enter save snippet, Esc closes menus/dialogs, arrow-key row navigation in lists, Enter opens preview. Focus ring always visible.
6. **Density:** comfortable default (row height ≥32px), compact optional. Font size ≥14px body.
7. **Reduced motion:** respect OS setting; toasts slide only if motion allowed.
8. **Human labels everywhere:** no pid, epoch, raw JSON, or absolute paths in primary UI (paths in properties/tooltip only).

---

## 8. Safety whitelist (enforcement summary)

- Rust layer canonicalizes + checks every path on every command against root + extra_roots (+ declared deploy/housekeeping exceptions scoped to those operations).
- Symlink/junction escape: resolve final target, re-check; escape = refuse with plain message.
- No generic exec/read/write commands exist to abuse; command surface is exhaustive (§3).
- Actions: argv only, no shell; cwd inside whitelist; confirm defaults on for non-readonly.
- Deploy: ssh host alias from user ssh config only (no passwords handled/stored by AIDE, keys stay user's), newer-only + dry-run + confirm schema-enforced, no server deletes v1.
- Deletes: trash only, recoverable, confirm. Archive: mirror + undo. Overwrites: never; timestamp suffix + report.
- Edits: backup-first, atomic write, size caps, extension allowlist for markdown edit.
- Git: read-only commands only in example configs; core has no git-write path to enable.
- Local-first: no network except declared deploy ssh and action commands themselves; no telemetry, no update check in working version.
- Config itself is trusted user input (Matty writes it) — whitelist protects against UI bugs/drag accidents and future portable-version users, not against the config author. Stated plainly so nobody oversells it later.

---

## 9. Acceptance tests (M0 exit + per-milestone gates)

### M0 exit (this doc)
- [ ] Colony + FRANK example configs (§2.3/§2.4) validate against §2.2 rules (paper validation now; validator code is first M1 task).
- [ ] Every FRANK hub feature maps to schema/core or is listed FRANK-only (chat/RAG, staging-manifest NOW is core `manifest` source, auto-audit reports = watched tab + notifications).
- [ ] Matty approves: TOML, Tauri, storage layout, milestone model, zebra requirement. Approval = build M1.

### M1 gate
- App launches, loads Colony config from config dir, project picker + header + session timer render.
- Whitelist test: command with `..\` escape and symlink escape both refused (automated Rust test).
- Invalid config edit: last-good keeps running, error toast names key.

### M2 gate (fixture checklist copy)
- Done advances NEXT; Skip reorders below next unchecked and item returns; only-item skip no-op; capture appends timestamped; backups exist for every write; snippets CRUD/search/copy/export/import-merge pass; delete-all snippets does not reseed; restart persistence.

### M3 gate (fixture project)
- Zebra rows visible dark+light (screenshot check), drag move/collision-suffix/undo, trash+restore, archive+undo, context menu copy path/contents, markdown render/edit/save+backup, checklist toggle from rendered view, traversal refused, readonly tab mutations refused.

### M4 gate (real Colony session)
- Milestone picker M1–M19, M6 default, browse read-only, switch confirm writes config; ArtPool drag delivery to outgoing; LoreCodex edit+save; NOW shows Unity when running; Matty completes a real session step without terminal for those operations.

### M5 gate
- Git status action logs human-named, no write path; deploy dry-run lists exactly newer files (fixture server dir), confirmed deploy transfers only those, no deletes; housekeeping count/confirm/undo; notification on action finish, no flood on restart.

### Portable gate (post-working-version, base M6)
- Clean-machine run with example config, no personal paths in defaults, README/screenshots, license/repo hygiene, public/private decision explicit.

---

## 10. Build order

1. **M0** this spec + Matty approval. (Repo exists: `C:\srv\workspace\AIDE`, private, MIT, Node gitignore — add Rust gitignore entries at M1.)
2. **M1** Tauri skeleton + config parse/validate + whitelist + shell UI. Validator first, UI second.
3. **M2** checklist + Now/Next/Done/Skip/capture + snippets. (Daily-use value lands here even before file tabs.)
4. **M3** file tabs + zebra lists + drag/context/markdown.
5. **M4** Colony config real paths + milestone picker + ArtPool/LoreCodex. **Working version declared here** if M4 gate passes; Matty back to Colony Drift development with AIDE as hub.
6. **M5** actions/deploy/housekeeping/notifications.
7. **Portable phase** packaging, example configs scrubbed, open-source decision. Revisit framework/density/theme defaults with fresh eyes then, not during working build.

Order rationale: checklist value before file management; Colony daily use before deploy; portable concerns explicitly last so they cannot block the working version.

---

## 11. Risks

| Risk | Impact | Mitigation |
|---|---|---|
| Rust/Tauri learning curve slows M1 | Working version delayed | Thin Rust layer (fs/process/config only), UI in TS; hub patterns already designed, no design invention during build |
| WebView2 clipboard/file-drag quirks | Copy/drag friction (hub already hit clipboard) | Fallback manual-copy modal kept; drag tested at M3 gate on real WebView2, HTML5 drag + Tauri file-drop both evaluated |
| Checklist real format differs (sections vs files) | Milestone model rework | §6 schema-addition path pre-planned; confirm real files at M4 start, before picker code |
| Scope creep toward portable/open-source | Working version never lands | Portable gate explicitly last; M0–M5 acceptance has no public-user criteria |
| Config schema underpowered for FRANK proof | Core hardcoded hacks later | FRANK paper config validated at M0; unmapped features listed, not waved through |
| Windows file locking (Unity/editor holding files) | Move/edit failures | Rename-retry + plain error toast naming locking likely cause; never force |
| Deploy newer-only mtime skew (server clock) | Wrong transfer set | Dry-run listing is human-reviewed every time v1; compare size+mtime, report both |
| AIDE name collision if open-sourced | Rename pain later | Private working version unaffected; name check is portable-phase gate item |
| Matty context-switches back to FRANK/Colony mid-build | AIDE stalls half-built | M2 already daily-useful; each milestone gate leaves a usable app, no big-bang |

---

## 12. Open questions (decide at named milestone, not now)

- M1: frontend framework none vs Svelte (default none; switch only on measured UI-state pain).
- M2: snippets global+tag (assumed) vs per-project store.
- M4: checklist files vs roadmap sections; Colony NOW sources beyond Unity/pin; exact Unity/checklist/ArtPool paths.
- M5: deploy transport implementation (ssh/scp vs rsync if available on dagon); OS toasts yes/no.
- Portable: name check, license already MIT in repo, public vs private, FRANK migration.
