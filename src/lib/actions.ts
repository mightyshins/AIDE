// M5 pure logic: actions / deploy / notifications display rules.
// Rust is the authority for running anything; these only shape the UI.

export interface JobLike {
  id: string; label: string; status: string; log_name: string;
}
export interface NotificationLike { id: string; read: boolean }

/** Human slug for log names: "LoreCodex → dagon" -> "lorecodex-dagon". */
export function slugifyName(name: string): string {
  const s = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  return s || "job";
}

/** Shell interpreters are never valid action argv[0] (argv-only rule). */
export function isShellProgram(argv0: string): boolean {
  const base = argv0.split(/[\\/]/).pop()?.toLowerCase().replace(/\.exe$/, "") ?? "";
  return ["cmd", "powershell", "pwsh", "sh", "bash", "zsh", "wscript", "cscript"].includes(base);
}

/** Deploy button unlocks only after a dry-run finished OK this session. */
export function deployReady(dryRunDone: Record<string, boolean>, name: string): boolean {
  return dryRunDone[name] === true;
}

export function unreadCount(list: NotificationLike[]): number {
  return list.filter((n) => !n.read).length;
}

export function runningJobs<T extends JobLike>(jobs: T[]): T[] {
  return jobs.filter((j) => j.status === "running");
}

/** NOW strip text from running jobs; calm when idle. */
export function nowText(jobs: JobLike[]): string {
  const r = runningJobs(jobs);
  if (!r.length) return "Nothing running. Breathe.";
  return r.map((j) => j.label).join(" · ");
}

/** Job finished (done/failed) since last poll -> toast text, else null. */
export function finishedToast(prev: JobLike[], next: JobLike[]): string | null {
  const before = new Map(prev.map((j) => [j.id, j.status]));
  for (const j of next) {
    if (before.get(j.id) === "running" && j.status !== "running")
      return `${j.label}: ${j.status}. Log ${j.log_name}`;
  }
  return null;
}
