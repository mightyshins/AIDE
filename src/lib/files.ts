// File-list helpers (shared folders + config tabs). Rust enforces paths;
// these only shape display / move choices.
export const SHARED_FOLDERS = ["incoming", "incoming/read", "outgoing", "outgoing/read", "approved", "archive"] as const;
export type SharedFolder = (typeof SHARED_FOLDERS)[number];

export function isSharedFolder(s: string): s is SharedFolder {
  return (SHARED_FOLDERS as readonly string[]).includes(s);
}

export function sharedMoveTargets(from: string): SharedFolder[] {
  switch (from) {
    case "incoming": return ["incoming/read", "approved", "archive"];
    case "outgoing": return ["outgoing/read", "approved", "archive"];
    case "incoming/read":
    case "outgoing/read": return ["approved", "archive"];
    default: return [];
  }
}

export function moveLabel(dest: SharedFolder): string {
  if (dest === "approved") return "Approve";
  if (dest === "archive") return "Archive";
  return "Mark as read";
}
const TEXT_EXT = new Set([
  "md", "txt", "log", "json", "jsonl", "toml", "yaml", "yml", "csv",
  "rs", "ts", "js", "py", "cs", "html", "css", "xml", "ini", "cfg",
  "cmd", "bat", "ps1", "sh",
]);

export function isTextName(name: string): boolean {
  const ext = name.split(".").pop()?.toLowerCase() ?? "";
  return TEXT_EXT.has(ext);
}

export function formatSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB"];
  let v = bytes / 1024;
  let u = 0;
  while (v >= 1024 && u < units.length - 1) { v /= 1024; u++; }
  return `${v >= 100 ? Math.round(v) : v.toFixed(1)} ${units[u]}`;
}

/** Single filename only — no separators, no dotdot. Mirror of Rust check. */
export function isPlainFilename(name: string): boolean {
  return !!name && !name.includes("/") && !name.includes("\\") &&
    name !== "." && name !== "..";
}

/** Strip the .txt unrun/unreviewed marker: run.cmd.txt -> run.cmd. */
export function stripTxtMarker(name: string): string | null {
  return /\.txt$/i.test(name) && name.length > 4 ? name.slice(0, -4) : null;
}

/** Other config tabs a file can move to (excludes current + readonly). */
export function tabMoveTargets<T extends { name: string; readonly: boolean }>(
  tabs: T[], from: string): T[] {
  return tabs.filter((t) => t.name !== from && !t.readonly);
}

const IMAGE_EXT = new Set(["png", "jpg", "jpeg", "gif", "webp", "bmp", "ico", "svg"]);
export function isImageName(name: string): boolean {
  return IMAGE_EXT.has(name.split(".").pop()?.toLowerCase() ?? "");
}
/** Safe relative subdir: plain components joined by /, no dotdot/backslash. */
export function isSafeSubdir(s: string): boolean {
  return s === "" || s.split("/").every((p) => isPlainFilename(p) && p !== ".");
}
export function joinSubdir(base: string, name: string): string {
  return base ? `${base}/${name}` : name;
}
export function parentSubdir(s: string): string {
  const i = s.lastIndexOf("/");
  return i < 0 ? "" : s.slice(0, i);
}
