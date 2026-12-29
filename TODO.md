# AIDE — TODO

AIDE = Adaptive Intelligence for Daily Efficiency in workspace.
Working Colony Drift version first; portable/open-source last (M6).
Standard folder: `TODO.md` (state), `AGENTS.md` (assistant scope), `milestones/M*.md` (per-milestone scope/acceptance).

## Now
- [x] File preview modal + split option: click opens modal overlay (render/source/edit/copy, Esc/backdrop/Close, unsaved-edit confirm); Modal/Split toggle remembered (localStorage), split = list left / preview right sticky, own scroll; Files/Shared/AGENTS (logic tested 17/17, build pass, PC verify pending)
- [ ] Preview modal/split PC verify: run.cmd, click LoreCodex .md + ArtPool image + Shared file + AGENTS, toggle Split, reopen app (remembered), Esc close
- [ ] UI tabs PC verify: Checklist/Files/Snippets/AGENTS/Shared under NOW bar, shared move/drag on real C:\srv\shared
- [x] UI tabs under NOW bar (pinned header/NOW/capture; default Checklist; Files=config tabs list+preview, Shared=incoming/outgoing/archive list+preview+confirm move/drag, no overwrite; logic tested, PC verify pending)
- [ ] M2 PC verify: cargo test + npm run tauri dev, Done/Skip/capture/snippets on real files
- [x] M2: standard folder wired into app (TODO.md + milestones/M{n}.md + AGENTS.md read; logic tested, PC verify pending)
- [x] M2: Done / Skip on checklist NEXT (persistent reorder, .bak backup, atomic write, no shame; logic tested)
- [x] M2: quick capture appends to TODO.md capture section
- [x] M2: snippet saver (global store, project tag, search/copy/delete, seed-once)

## Done
- [x] M0 design spec approved by Matty (2026-12-29) — `docs/M0-design.md`
- [x] M1 Tauri shell runs on PC; project picker, session timer, Now/Next strip
- [x] M1 zebra rows verified good (dark, alternating backgrounds)
- [x] M1 config validator: schema, whitelist path-escape, deploy flags, argv-only actions
- [x] M1 Colony Drift + FRANK example configs
- [x] test.cmd / run.cmd launchers (rename .txt to run), .gitignore
- [x] Logo/icon placed (`assets/logo.png`, `src-tauri/icons/icon.ico`)

## Next milestones
- [x] M3: markdown render/source/edit (backup save), context menu copy path/name/contents + rename/strip-.txt/properties, drag between config tabs + shared, archive/trash recoverable with Undo, lighter input bars (logic tested, PC verify pending)
- [ ] M3 PC verify: cargo test + tauri dev, edit a LoreCodex .md, drag ArtPool file between tabs, trash + Undo on real files
- [x] M4: Colony standard folder created on PC (TODO.md + milestones/M1–M19 from roadmap v1.5 titles, M1–M5 complete, M6 current overnight/survive/build/send; no overwrite — folder/files were absent)
- [x] M4: Colony config tabs verified against real tree (ArtPool incoming/outgoing/furniture/qa/authority + LoreCodex exist; outgoing is subfolders)
- [x] M4: image preview (data-URL, 8 MB cap) + contact-sheet grid/thumbnails + subfolder browsing (Up, safe-subdir guard, move/rename/archive top-level only) + milestone picker labels from M{n}.md headings (logic tested 15/15, build pass, PC verify pending)
- [ ] M4 PC verify + **working version declared** by Matty: test.cmd/run.cmd, Colony checklist NEXT = overnight, browse M1–M19, ArtPool outgoing → subfolder contact sheet, LoreCodex edit
- [x] M5: logo header (public/logo.png) + Actions tab — argv-only action jobs with human log names (run-<name>-YYYY-MM-DD-HHMM.log), detached Unity, timeout kill, shell interpreters refused; LoreCodex deploy dry-run-first (ssh find listing, plan stored) then confirm + scp -p newer-only via config ssh_key (BatchMode, no credentials); housekeeping move_glob confirm/never-overwrite/undo; notifications bell (watched tabs + shared incoming + job finish, seed-on-first-run, mark read) + NOW strip shows running jobs (logic tested 20/20, build pass, Rust PC verify pending)
- [ ] M5 PC verify: test.cmd/run.cmd, logo in header, Git status action + log, deploy Dry-run (dagon alias/key) then Deploy, bell after touching ArtPool incoming
- [x] M6: bundle config NSIS (per-user) + MSI, icon set 32/128/128@2x/icon.png/icon.ico, build.cmd.txt, first-run %APPDATA%\AIDE\configs fallback + seeded example.toml, README install/standard-folder/screenshots placeholder, CONTRIBUTING/SECURITY/CHANGELOG/LICENSE, version 0.1.0 in package/Cargo/tauri.conf (npm test 20/20, build pass, Rust/installer PC verify pending; private still, no publish)
- [ ] M6 PC verify: build.cmd -> NSIS+MSI installers, install NSIS, first run seeds %APPDATA%\AIDE\configs\example.toml, copy+edit config, app loads project
- [ ] M6 public-release gates (not now): name-collision check, CSP tighten, code signing decision, screenshots, public repo decision

## Known issues
- [x] Colony checklist path fixed to standard folder (TODO.md + milestones/M{n}.md)
- [ ] Rust not compiled in VM; PC `cargo test` is the real check
- [ ] Cargo PATH per terminal: `$env:Path += ";$env:USERPROFILE\.cargo\bin"`
