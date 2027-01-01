import { type FileEntry, type JobInfo, type MailSummary, type NotificationInfo, type Preview, type ProjectInfo, type ProjectState, type UiTab, type Undo } from "./types";
import { parseChecklist } from "../lib/checklist";
import { type SharedFolder } from "../lib/files";
import { SETTINGS_KEY, parseSettings, type Settings, type Toast } from "../lib/polish";
import { PREVIEW_LAYOUT_KEY, parsePreviewLayout, type PreviewLayout } from "../lib/preview";
import { type Snippet } from "../lib/snippets";

export const demoShared: Record<SharedFolder, FileEntry[]> = {
  incoming: [{ name: "logo.png", is_dir: false, size: 802501 }, { name: "notes.md", is_dir: false, size: 1234 }],
  outgoing: [{ name: "briefing.md", is_dir: false, size: 5496 }],
  "incoming/read": [], "outgoing/read": [], approved: [], archive: [],
};

export const demoTabFiles: Record<string, FileEntry[]> = {
  "ArtPool outgoing": [{ name: "emberhoof.png", is_dir: false, size: 240000 }, { name: "moonveil.png", is_dir: false, size: 180000 }],
  "LoreCodex": [{ name: "index.md", is_dir: false, size: 4200 }, { name: "run.cmd.txt", is_dir: false, size: 90 }],
};

export const demoText: Record<string, string> = {
  "index.md": "# LoreCodex\n\n- [x] Moonveil canon\n- [ ] Emberhoof wiring\n",
  "notes.md": "# Notes\n\nDemo **markdown**.\n",
  "briefing.md": "# Briefing\n",
  "run.cmd.txt": "@echo demo\n",
};

export const demoStored: Record<string, FileEntry> = {};

export function demoState(slug: string, demoMd: string, viewing: number | null): ProjectState {
  const items = parseChecklist(demoMd).map((i) => ({ text: i.text, done: i.done }));
  return {
    slug, name: slug, todo_exists: true, agents_exists: true,
    agents_preview: "# AGENTS.md\n\nDemo assistant scope (browser only).",
    milestones: Array.from({length:19},(_,i)=>i+1).map((n) => ({ n, label: `M${n}`, current: n === 6 })),
    current_milestone: 6, viewing_milestone: viewing, readonly_browse: viewing !== null && viewing !== 6,
    source_label: viewing ? `milestones/M${viewing}.md` : "milestones/M6.md",
    items, next: items.find((i) => !i.done)?.text ?? null,
    done: items.filter((i) => i.done).length, total: items.length,
    note: "Demo data (browser preview).",
    tabs: Object.keys(demoTabFiles).map((name) => ({ name, kind: "files", readonly: false, exists: true })),
    shared_root: slug,
    actions: [{ name: "Git status", confirm: false, readonly: true, detached: false },
              { name: "Run tests", confirm: true, readonly: false, detached: false }],
    deploys: [{ name: "LoreCodex \u2192 dagon", target: "dagon:/usr/share/nginx/html/cd-lore" }],
    housekeeping: [{ name: "Move read reviews D \u2192 C", confirm: true, undo: true }],
  };
}

class WorkspaceState {
  demoMd = "- [x] Crash scenario\n- [x] Tools/crafting\n- [ ] Overnight fast-forward\n- [ ] Survive multiple days\n- [ ] Build + zip for friends\n";
  demoSnippets: Snippet[] = [
    { id: "seed-cargo-path", title: "Cargo PATH (PowerShell)", body: "$env:Path += \";$env:USERPROFILE\\.cargo\\bin\"", tags: ["rust"], project: "aide" },
  ];

  projects: ProjectInfo[] = [
    { slug: "colony-drift", name: "Colony Drift", ok: true, warnings: [], errors: [] },
    { slug: "frank", name: "FRANK", ok: true, warnings: [], errors: [] },
  ];
  current = this.projects[0];

  viewing: number | null = null;
  project: ProjectState = demoState(this.current.slug, this.demoMd, this.viewing);
  snippets: Snippet[] = this.demoSnippets;
  editingSnippetId: string | null = null;

  snipDraft = { title: "", tags: "", body: "", project: "" };
  composing = false;
  snippetProject = this.current.slug;
  snippetFilter = "all";
  snippetQuery = "";
  selectedSnippet = "";
  snippetScroll = 0;
  copiedId = "";
  copyTimer = 0;

  toast: Toast | null = null;
  toastTimer: ReturnType<typeof setTimeout> | null = null;

  settings: Settings = parseSettings((() => { try { return localStorage.getItem(SETTINGS_KEY); } catch { return null; } })());

  loading = ""; // human label of in-flight load, "" = idle
  invokeFn: ((cmd: string, args?: Record<string, unknown>) => Promise<any>) | null = null;

  // Tabs under the NOW bar. Checklist is the default landing tab.
  tab: UiTab = "checklist";
  fileTab = "";               // selected config tab name (Files panel)
  fileSubdir = "";            // relative subfolder inside fileTab
  thumbs: Record<string,string> = {}; // contact-sheet data URLs by name
  tabFiles: FileEntry[] = [];
  sharedFolder: SharedFolder = "incoming";
  fileRequest = 0;
  sharedRequest = 0;
  sharedLayout: PreviewLayout = "split";

  sharedFiles: FileEntry[] = [];
  preview: Preview | null = null;

  unsavedLocally = false;

  previewCtx: { kind: "tab" | "shared" | "agents"; location: string; name: string } | null = null;
  previewMode: "render" | "source" | "edit" = "source";
  // Modal overlay by default; split = list left / preview right. Remembered.
  previewLayout: PreviewLayout = parsePreviewLayout(
    (() => { try { return localStorage.getItem(PREVIEW_LAYOUT_KEY); } catch { return null; } })());
  previewJustOpened = false;
  paneHidden = false;
  fileModal = false;
  pendingFileClick = 0;
  expandedTask = "";

  mail: MailSummary = { incoming: 0, replies: {} };
  mailVersion = 0;

  listNote = "";

  lastUndo: { label: string; undo: Undo; ids?: string[] } | null = null;
  jobs: JobInfo[] = [];
  notifications: NotificationInfo[] = [];
  bellOpen = false;
  notificationRevision = 0;
  dryRunDone: Record<string, boolean> = {};
  hkUndo: Record<string, boolean> = {};
  logView: { title: string; text: string } | null = null;
  ctxMenu: { x: number; y: number; kind: "tab" | "shared"; name: string; size: number; isDir: boolean } | null = null;

  readingProject = "";
  restoring = false;

  workspaceEpoch = 0;

  noteVisible=false;

  folderQuery = "";
  mailFilter = "All";

  undoTaskKey = "";
  movingTask: number | null = null;
}

export const ui = new WorkspaceState();

export const activeLayout = () => ui.tab === "shared" ? ui.sharedLayout : ui.previewLayout;

export const incomingFolder = () => ui.sharedFolder === "incoming" || ui.sharedFolder === "incoming/read";

export const todoView = 4294967295;
