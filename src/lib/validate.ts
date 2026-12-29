// TS mirror of Rust validator rules (M0 §2.2) for demo/tests; Rust is authority.
export interface ValidationResult { ok: boolean; errors: string[]; warnings: string[] }
const KINDS = ["files", "markdown", "images", "checklist", "log"];
export function validateConfig(cfg: any): ValidationResult {
  const errors: string[] = []; const warnings: string[] = [];
  if (cfg?.schema_version !== 1) errors.push(`schema_version: unsupported ${cfg?.schema_version}`);
  if (!cfg?.project?.name) errors.push("project.name required");
  if (!/^[a-z0-9-]+$/.test(cfg?.project?.slug ?? "")) errors.push("project.slug must be [a-z0-9-]");
  if (!cfg?.project?.root) errors.push("project.root required");
  const tabNames = new Set<string>();
  for (const t of cfg?.tabs ?? []) {
    if (tabNames.has(t.name)) errors.push(`duplicate tab name: ${t.name}`);
    tabNames.add(t.name);
    if (!KINDS.includes(t.kind)) errors.push(`tab ${t.name}: bad kind ${t.kind}`);
    if (String(t.path).split(/[\\/]/).includes("..")) errors.push(`tab ${t.name}: path escapes root`);
  }
  const actNames = new Set<string>();
  for (const a of cfg?.actions ?? []) {
    if (actNames.has(a.name)) errors.push(`duplicate action name: ${a.name}`);
    actNames.add(a.name);
    if (!Array.isArray(a.command) || a.command.length === 0 || a.command.some((c: any) => typeof c !== "string"))
      errors.push(`action ${a.name}: command must be non-empty argv array`);
    else if (isShellProgram(a.command[0]))
      errors.push(`action ${a.name}: shell interpreter not allowed (argv only): ${a.command[0]}`);
  }
  for (const d of cfg?.deploy ?? []) {
    if (d.newer_only !== true) errors.push(`deploy ${d.name}: newer_only must be true in v1`);
    if (d.confirm !== true) errors.push(`deploy ${d.name}: confirm must be true in v1`);
    if (d.dry_run_first !== true) errors.push(`deploy ${d.name}: dry_run_first must be true in v1`);
    if (!/^[A-Za-z0-9._@-]+:\/[^'" ;&|$`\\]*$/.test(String(d.target ?? "")))
      errors.push(`deploy ${d.name}: target must be host:/abs/path, plain chars`);
    if (d.ssh_key != null && (!String(d.ssh_key) || /["'\n]/.test(String(d.ssh_key))))
      errors.push(`deploy ${d.name}: ssh_key must be a plain path`);
  }
  for (const h of cfg?.housekeeping ?? []) {
    if (h.kind !== "move_glob") errors.push(`housekeeping ${h.name}: bad kind ${h.kind}`);
    if (!/[\\/][^\\/]+$/.test(String(h.source_glob ?? "")))
      errors.push(`housekeeping ${h.name}: source_glob must be dir/pattern`);
  }
  if (cfg?.shared != null) {
    const roots = [cfg?.project?.root, ...(cfg?.extra_roots ?? []), ...(cfg?.project?.extra_roots ?? [])].filter(Boolean);
    if (!cfg.shared.root) errors.push("shared.root required when [shared] present");
    else if (!isInsideWhitelist(String(cfg.shared.root), roots))
      errors.push(`shared.root escapes whitelist (add to extra_roots): ${cfg.shared.root}`);
  }
  const known = ["schema_version","project","extra_roots","shared","tabs","checklist","now_sources","actions","deploy","housekeeping","snippets","ui"];
  for (const k of Object.keys(cfg ?? {})) if (!known.includes(k)) warnings.push(`unknown key: ${k}`);
  return { ok: errors.length === 0, errors, warnings };
}
export function isInsideWhitelist(path: string, roots: string[]): boolean {
  const norm = (p: string) => p.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
  const parts: string[] = [];
  for (const seg of norm(path).split("/")) {
    if (seg === "..") parts.pop(); else if (seg !== ".") parts.push(seg);
  }
  const joined = parts.join("/");
  return roots.some((r) => { const rn = norm(r); return joined === rn || joined.startsWith(rn + "/"); });
}

/** Shell interpreters are never valid action argv[0] (argv-only rule). */
export function isShellProgram(argv0: string): boolean {
  const base = String(argv0).split(/[\\/]/).pop()?.toLowerCase().replace(/\.exe$/, "") ?? "";
  return ["cmd", "powershell", "pwsh", "sh", "bash", "zsh", "wscript", "cscript"].includes(base);
}
