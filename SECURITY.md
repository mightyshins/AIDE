# Security — AIDE

AIDE is a local desktop app. It has no server, no accounts, and no
telemetry. Its security model is about **not letting config or UI input
escape the folders and commands the user explicitly configured**.

## Trust boundaries

- **Config author is trusted.** A project TOML is code-adjacent: its
  `[[actions]]` argv arrays run as your user when you click them, and
  deploy targets/keys come from config. Only load configs you wrote or
  reviewed. AIDE refuses shell interpreters (`cmd`, `powershell`, `sh`,
  …) as action commands and never builds shell strings.
- **Whitelist roots.** Every file operation must resolve inside the
  project's `root` + `extra_roots`. Rust re-checks this on every
  command, including canonicalized symlink/`..` escapes. There is no
  generic exec or arbitrary-read command exposed to the UI; commands
  are typed and resolve names against config.
- **Deploy** is schema-enforced newer-only + confirm + dry-run-first.
  ssh/scp run with `BatchMode` and the config's `ssh_key` *path*;
  AIDE never reads, stores, or prompts for credentials or key contents.
- **Destructive ops are recoverable:** edits write a `.bak` backup then
  atomic rename; archive/trash move to `%APPDATA%\AIDE\archive|trash\`
  with Undo; moves never overwrite.
- **Git is read-only** (status/diff/log style actions only by
  convention in shipped configs).

## Known limitations (0.1.0, private)

- CSP is currently `null` in `tauri.conf.json`; the frontend is local
  and markdown rendering escapes raw HTML / allowlists link schemes,
  but tightening CSP is tracked before any public release.
- Installers are unsigned; Windows SmartScreen will warn. Code signing
  is a public-release decision, not done.
- Name/trademark collision check for "AIDE" is pending before public
  release.

## Reporting

Private for now: report issues directly to the maintainer. Before a
public release this section gets a real contact + disclosure policy.
Do not include personal config contents (paths/hosts/key locations) in
reports — redact them.
