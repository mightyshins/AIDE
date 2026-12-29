// M7 polish: settings, shortcuts, empty/loading copy, toast kinds.
// Pure logic only — DOM/localStorage wiring lives in main.ts.
export const APP_VERSION = "0.1.0";
export const SETTINGS_KEY = "aide.settings";

export type Theme = "system" | "dark" | "light";
export type Density = "comfortable" | "compact";
export interface Settings { theme: Theme; density: Density }
export const DEFAULT_SETTINGS: Settings = { theme: "system", density: "comfortable" };

export function parseSettings(raw: string | null | undefined): Settings {
  if (!raw) return { ...DEFAULT_SETTINGS };
  try {
    const v = JSON.parse(raw) as Partial<Settings>;
    return {
      theme: v.theme === "dark" || v.theme === "light" ? v.theme : "system",
      density: v.density === "compact" ? "compact" : "comfortable",
    };
  } catch { return { ...DEFAULT_SETTINGS }; }
}

export type ToastKind = "info" | "success" | "error";
export interface Toast { text: string; kind: ToastKind }
/** Errors stay until dismissed; info/success may auto-dismiss. */
export function toastAutoDismissMs(kind: ToastKind): number | null {
  return kind === "error" ? null : 5000;
}

export const UI_TABS = ["checklist", "files", "snippets", "agents", "shared", "actions", "settings"] as const;
export type ShortcutAction =
  | { type: "tab"; tab: typeof UI_TABS[number] }
  | { type: "focus-capture" } | { type: "done" } | { type: "skip" }
  | { type: "settings" } | { type: "refresh" } | null;

export interface KeyLike {
  key: string; ctrlKey?: boolean; metaKey?: boolean; altKey?: boolean;
  /** True when focus is in an input/textarea/select/contentEditable. */
  typing?: boolean;
}

/**
 * Keyboard shortcuts. Ctrl/Cmd combos work while typing (except in the
 * editor, where Ctrl+S etc. are left alone — we bind none of those);
 * bare keys (?, d, s) never fire while typing.
 */
export function shortcutFor(e: KeyLike): ShortcutAction {
  const mod = !!(e.ctrlKey || e.metaKey);
  if (mod && /^[1-7]$/.test(e.key)) return { type: "tab", tab: UI_TABS[Number(e.key) - 1] };
  if (mod && e.key.toLowerCase() === "k") return { type: "focus-capture" };
  if (mod && e.key === ",") return { type: "settings" };
  if (mod && e.key.toLowerCase() === "r" && e.altKey) return { type: "refresh" };
  if (e.altKey && !mod && e.key.toLowerCase() === "d") return { type: "done" };
  if (e.altKey && !mod && e.key.toLowerCase() === "s") return { type: "skip" };
  if (!mod && !e.altKey && !e.typing && e.key === "?") return { type: "settings" };
  return null;
}

export const SHORTCUT_HELP: { keys: string; does: string }[] = [
  { keys: "Ctrl+1 … Ctrl+7", does: "Switch tab (Checklist, Files, Snippets, AGENTS, Shared, Actions, Settings)" },
  { keys: "Ctrl+K", does: "Jump to quick capture" },
  { keys: "Alt+D / Alt+S", does: "Done / Skip the NEXT item" },
  { keys: "Ctrl+, or ?", does: "Settings + About + this list" },
  { keys: "Alt+Ctrl+R", does: "Refresh project state" },
  { keys: "Esc", does: "Close preview / notifications / menu" },
];

/** Contextual empty-state copy: what it is + the one next action. */
export function emptyState(what: string): string {
  switch (what) {
    case "checklist": return "No checklist items yet. Quick-capture above, or add `- [ ] …` lines to TODO.md / the milestone file.";
    case "checklist-done": return "All clear — every item is done. Capture the next thing above.";
    case "files": return "This tab is empty. Drop files in the folder, or drag one here from another tab.";
    case "shared-incoming": return "Incoming is empty. Files an agent sends you land here.";
    case "shared-outgoing": return "Outgoing is empty. Move a file here to hand it to an agent.";
    case "shared-archive": return "Archive is empty. Finished hand-offs get parked here.";
    case "snippets": return "No snippets yet. Save one below — commands you retype are the best candidates.";
    case "snippets-search": return "No snippets match that search. Clear it to see them all.";
    case "agents": return "No AGENTS.md in the project root. Add one to give assistants their scope/rules for this project.";
    case "actions": return "No actions in config. Add [[actions]] to the project .toml (argv arrays, never shell strings).";
    case "deploy": return "No deploy in config. Add [[deploy]] with newer_only + confirm + dry_run_first.";
    case "housekeeping": return "No housekeeping in config.";
    case "jobs": return "No jobs yet this session. Run an action above; its log lands here.";
    case "notifications": return "Nothing yet. Watched-tab changes and finished jobs land here.";
    default: return "Nothing here yet.";
  }
}

export function loadingLabel(what: string): string {
  return `Loading ${what}…`;
}
