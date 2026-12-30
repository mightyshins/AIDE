import { highlightMarkdown, markdownEditor, bindMarkdownEditor } from "./lib/markdownEditor";
import { newWorkspace } from "./workspace";
import { installDrops, newHandoff, receiveFiles } from "./handoff";
import "./style.css";
import { parseChecklist, applyDone, applySkip, applyCapture } from "./lib/checklist";
import { searchSnippets, parseTags, removeSnippet, updateSnippet, type Snippet } from "./lib/snippets";
import { SHARED_FOLDERS, sharedMoveTargets, moveLabel, formatSize, stripTxtMarker, tabMoveTargets, isTextName, isImageName, joinSubdir, parentSubdir, type SharedFolder } from "./lib/files";
import { renderMarkdown, isMarkdownName } from "./lib/markdown";
import { parsePreviewLayout, shouldClosePreview, hasUnsavedEdits, PREVIEW_LAYOUT_KEY, type PreviewLayout } from "./lib/preview";
import { deployReady, unreadCount, nowText, finishedToast, runningJobs } from "./lib/actions";
import { APP_VERSION, SETTINGS_KEY, parseSettings, toastAutoDismissMs, shortcutFor, SHORTCUT_HELP, emptyState, loadingLabel, type Settings, type Toast, type ToastKind } from "./lib/polish";

interface ProjectInfo { slug: string; name: string; ok: boolean; warnings: string[]; errors: string[] }
interface Item { text: string; done: boolean }
interface MilestoneInfo { n: number; label: string; current: boolean }
interface TabInfo { name: string; kind: string; readonly: boolean; exists: boolean }
interface ActionInfo { name: string; confirm: boolean; readonly: boolean; detached: boolean }
interface DeployInfo { name: string; target: string }
interface HousekeepingInfo { source_glob?: string; dest?: string; name: string; confirm: boolean; undo: boolean }
interface JobInfo { id: string; slug: string; label: string; status: string; log_name: string; started_label: string; detail: string }
interface NotificationInfo { id: string; kind: string; title: string; body: string; read: boolean; created_label: string }
interface ProjectState {
  slug: string; name: string; todo_exists: boolean; agents_exists: boolean;
  agents_preview: string; milestones: MilestoneInfo[];
  current_milestone: number | null; viewing_milestone: number | null;
  readonly_browse: boolean; source_label: string; items: Item[];
  next: string | null; done: number; total: number; note: string;
  tabs: TabInfo[]; shared_root: string | null;
  actions: ActionInfo[]; deploys: DeployInfo[]; housekeeping: HousekeepingInfo[];
}
interface FileEntry { name: string; is_dir: boolean; size: number }
interface Preview { title: string; text: string; note: string; path: string; editable: boolean; image?: string | null }
type UiTab = "checklist" | "files" | "snippets" | "shared" | "actions" | "settings";

const esc = (s: string) => s.replace(/[&<>"']/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));

// Browser-preview demo state (Tauri replaces it with real files).
let demoMd = "- [x] Crash scenario\n- [x] Tools/crafting\n- [ ] Overnight fast-forward\n- [ ] Survive multiple days\n- [ ] Build + zip for friends\n";
let demoSnippets: Snippet[] = [
  { id: "seed-cargo-path", title: "Cargo PATH (PowerShell)", body: "$env:Path += \";$env:USERPROFILE\\.cargo\\bin\"", tags: ["rust"], project: "aide" },
];
const demoShared: Record<SharedFolder, FileEntry[]> = {
  incoming: [{ name: "logo.png", is_dir: false, size: 802501 }, { name: "notes.md", is_dir: false, size: 1234 }],
  outgoing: [{ name: "briefing.md", is_dir: false, size: 5496 }],
  "incoming/read": [], "outgoing/read": [], approved: [], archive: [],
};
const demoTabFiles: Record<string, FileEntry[]> = {
  "ArtPool outgoing": [{ name: "emberhoof.png", is_dir: false, size: 240000 }, { name: "moonveil.png", is_dir: false, size: 180000 }],
  "LoreCodex": [{ name: "index.md", is_dir: false, size: 4200 }, { name: "run.cmd.txt", is_dir: false, size: 90 }],
};
const demoText: Record<string, string> = {
  "index.md": "# LoreCodex\n\n- [x] Moonveil canon\n- [ ] Emberhoof wiring\n",
  "notes.md": "# Notes\n\nDemo **markdown**.\n",
  "briefing.md": "# Briefing\n",
  "run.cmd.txt": "@echo demo\n",
};
const demoStored: Record<string, FileEntry> = {};
function demoState(slug: string): ProjectState {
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

const app = document.querySelector<HTMLDivElement>("#app")!;
const started = Date.now();
let projects: ProjectInfo[] = [
  { slug: "colony-drift", name: "Colony Drift", ok: true, warnings: [], errors: [] },
  { slug: "frank", name: "FRANK", ok: true, warnings: [], errors: [] },
];
let current = projects[0];
const LAST_PROJECT_KEY = "aide.lastProject";
function rememberProject() {
  if (!current.ok) return;
  try { localStorage.setItem(LAST_PROJECT_KEY, current.slug); } catch { /* Storage unavailable */ }
}
let viewing: number | null = null;
let state: ProjectState = demoState(current.slug);
let snippets: Snippet[] = demoSnippets;
let editingSnippetId: string | null = null;

let snipDraft = { title: "", tags: "", body: "", project: "" };
let composing = false;
let snippetProject = current.slug;
let snippetFilter = "all";
let snippetQuery = "";
let selectedSnippet = "";
let snippetScroll = 0;
let copiedId = "";
let copyTimer = 0;

function availableSnippets() {
  if (snippetFilter === "everything") return snippets;
  return snippets.filter(s => !s.project || s.project === current.slug);
}

function snippetWorkspace() {
  if (snippetProject !== current.slug) {
    snippetProject = current.slug;
    snippetFilter = "all";
    snippetQuery = selectedSnippet = "";
    snippetScroll = 0;
    composing = false;
    editingSnippetId = null;
  }
  const shown = searchSnippets(availableSnippets().filter(s =>
    snippetFilter === "everything" || snippetFilter === "all" || (snippetFilter === "global" ? !s.project : !!s.project)), snippetQuery);
  const active = shown.find(s => s.id === selectedSnippet) ?? shown[0];
  selectedSnippet = active?.id ?? "";
  const meta = (s: Snippet) => `<span class="snippetMeta">${esc(s.project || "Global")} &nbsp; ${s.tags.map(tag => "#" + esc(tag)).join(" &nbsp; ")}</span>`;
  return `<div class="snippetTools">
    <input type="search" id="snipSearch" aria-label="Search snippets" placeholder="Search snippets" value="${esc(snippetQuery)}" />
    <select id="snippetFilter" aria-label="Filter snippets">
      ${[["everything","All projects"],["all","Project + global"],["project",current.name],["global","Global only"]].map(([key,label]) =>
        `<option value="${key}" ${snippetFilter === key ? "selected" : ""}>${esc(label)}</option>`).join("")}
    </select>
    <button id="newSnippet" ${composing ? "disabled" : ""}>+ New snippet</button>
  </div>
  <div class="snippetSpace">
    <ul class="rows snippetList">${shown.map(s => `<li><button data-snippet="${esc(s.id)}" aria-pressed="${active === s}" ${composing ? "disabled" : ""}>
      <strong>${esc(s.title)}</strong>${meta(s)}</button></li>`).join("") || `<li class="emptyState">${esc(emptyState(snippetQuery || snippetFilter !== "all" ? "snippets-search" : "snippets"))}</li>`}</ul>
    <section class="snippetDetail">${composing ? `
      <div class="snipForm">
        <h2>${editingSnippetId ? "Edit snippet" : "New snippet"}</h2>
        <label>Title<input id="snipTitle" value="${esc(snipDraft.title)}" /></label>
        <label>Available in<select id="snipScope">
          <option value="${esc(snipDraft.project || current.slug)}" ${snipDraft.project ? "selected" : ""}>${esc(projects.find(p => p.slug === (snipDraft.project || current.slug))?.name ?? (snipDraft.project || current.slug))} only</option>
          <option value="" ${!snipDraft.project ? "selected" : ""}>Global · all projects</option>
        </select></label>
        <label>Tags, comma separated<input id="snipTags" value="${esc(snipDraft.tags)}" /></label>
        <label>Snippet body<textarea id="snipBody" rows="6">${esc(snipDraft.body)}</textarea></label>
        <div><button id="snipSave">${editingSnippetId ? "Update snippet" : "Save snippet"}</button> <button id="snipCancel">Cancel</button></div>
      </div>` : active ? `
      <div class="snippetHead"><div><h2>${esc(active.title)}</h2>${meta(active)}</div>
        <button id="snippetCopy" aria-live="polite">${copiedId === active.id ? "Copied ✓" : "Copy"}</button>
        <details class="snippetMore"><summary aria-label="More actions">•••</summary><button id="snippetDelete">Delete</button></details>
      </div>
      <pre>${esc(active.body)}</pre><button id="snippetEdit">Edit</button>` : ""}
    </section>
  </div>`;
}
let toast: Toast | null = null;
let toastTimer: ReturnType<typeof setTimeout> | null = null;
function setToast(text: string, kind: ToastKind = "info") {
  toast = text ? { text, kind } : null;
  if (toastTimer) { clearTimeout(toastTimer); toastTimer = null; }
  const ms = toast ? toastAutoDismissMs(kind) : null;
  if (ms !== null) toastTimer = setTimeout(() => { toast = null; lastUndo = null; render(); }, ms);
}
let settings: Settings = parseSettings((() => { try { return localStorage.getItem(SETTINGS_KEY); } catch { return null; } })());
function applySettings() {
  document.documentElement.dataset.theme = settings.theme;
  document.documentElement.dataset.density = settings.density;
}
function saveSettings() {
  try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings)); } catch { /* private mode */ }
  applySettings(); render();
}
let loading = ""; // human label of in-flight load, "" = idle
let invokeFn: ((cmd: string, args?: Record<string, unknown>) => Promise<any>) | null = null;

// Tabs under the NOW bar. Checklist is the default landing tab.
let uiTab: UiTab = "checklist";
let fileTab = "";               // selected config tab name (Files panel)
let fileSubdir = "";            // relative subfolder inside fileTab
let thumbs: Record<string,string> = {}; // contact-sheet data URLs by name
let tabFiles: FileEntry[] = [];
let sharedFolder: SharedFolder = "incoming";
let sharedRequest = 0;
let sharedLayout: PreviewLayout = "split";
const activeLayout = () => uiTab === "shared" ? sharedLayout : previewLayout;
let sharedFiles: FileEntry[] = [];
let preview: Preview | null = null;
const previewDrafts = new WeakMap<Preview, string>();
function editorValue() {
  return preview ? previewDrafts.get(preview) ?? (previewMode === "edit" ? app.querySelector<HTMLTextAreaElement>("#editor")?.value ?? null : null) : null;
}
function dirtyPreview() { return !!preview && hasUnsavedEdits("edit", editorValue(), preview.text); }
function allowPreviewChange() { return !dirtyPreview() || window.confirm("Discard unsaved edits?"); }
let previewCtx: { kind: "tab" | "shared" | "agents"; location: string; name: string } | null = null;
let previewMode: "render" | "source" | "edit" = "source";
// Modal overlay by default; split = list left / preview right. Remembered.
let previewLayout: PreviewLayout = parsePreviewLayout(
  (() => { try { return localStorage.getItem(PREVIEW_LAYOUT_KEY); } catch { return null; } })());
let previewJustOpened = false;
let paneHidden = false;
let fileModal = false;
let pendingFileClick = 0;
let expandedTask = "";
let listNote = "";
type Undo =
  | { type: "move-tab"; name: string; from: string; to: string }
  | { type: "move-shared"; attachments?: string[]; name: string; from: SharedFolder; to: SharedFolder }
  | { type: "rename"; kind: "tab" | "shared"; location: string; from: string; to: string }
  | { type: "stored"; kind: "tab" | "shared"; location: string; name: string; bucket: string; stored: string };
let lastUndo: { label: string; undo: Undo } | null = null;
let jobs: JobInfo[] = [];
let notifications: NotificationInfo[] = [];
let bellOpen = false;
let notificationRevision = 0;
let dryRunDone: Record<string, boolean> = {};
let hkUndo: Record<string, boolean> = {};
let logView: { title: string; text: string } | null = null;
let ctxMenu: { x: number; y: number; kind: "tab" | "shared"; name: string; size: number; isDir: boolean } | null = null;

async function suggestIgnoreRules(projectList: ProjectInfo[]) {
  if (!invokeFn) return;
  for (const project of projectList) {
    const key = "aide.ignore.v1." + project.slug;
    try {
      if (!project.ok || localStorage.getItem(key)) continue;
      const rules = await invokeFn("project_ignore_rules", { slug: project.slug, add: false }) as string[];
      if (!rules.length) continue;
      const dialog = document.createElement("dialog");
      dialog.style.cssText = "background:var(--row-a);color:var(--text);border:1px solid var(--muted);border-radius:8px;max-width:min(460px,90vw)";
      dialog.innerHTML = `<form method="dialog"><h2>Keep AIDE files local in ${esc(project.name)}?</h2>
        <p>Add these missing rules to .gitignore? Already tracked files stay tracked.</p>
        <pre>${esc(rules.join("\n"))}</pre>
        <button value="add">Add</button> <button value="skip">Skip</button></form>`;
      document.body.append(dialog);
      const answer = await new Promise<string>(resolve => {
        dialog.onclose = () => resolve(dialog.returnValue);
        dialog.showModal();
      });
      dialog.remove();
      if (answer === "add") await invokeFn("project_ignore_rules", { slug: project.slug, add: true });
      if (answer) localStorage.setItem(key, answer);
    } catch (e) {
      setToast(`${project.name}: ${String(e)}`, "error");
      render();
    }
  }
}

async function init() {
  try {
    const { invoke } = await import("@tauri-apps/api/core");
    invokeFn = invoke as any;
    const list = await invokeFn!("list_projects") as ProjectInfo[];
    if (list.length) {
      projects = list;
      let previous: string | null = null;
      try { previous = localStorage.getItem(LAST_PROJECT_KEY); } catch { /* Storage unavailable */ }
      current = list.find(p => p.ok && p.slug === previous) ?? list.find(p => p.ok) ?? list[0];
    }
    snippets = await invokeFn!("snippets_list") as Snippet[];
    await refresh();
    await pollJobsNotifications();
    void installDrops(() => uiTab === "shared" ? outgoingWorkspace() : null).catch(e => {
      setToast(String(e), "error"); render();
    });
    await suggestIgnoreRules(list);
  } catch { render(); }
}

async function refresh() {
  loading = loadingLabel(current.name); render();
  if (invokeFn) {
    try {
      state = await invokeFn("get_project_state", { slug: current.slug, milestone: viewing });
    } catch (e) { setToast(String(e), "error"); }
  } else state = demoState(current.slug);
  if (!state.tabs.some((t) => t.name === fileTab)) fileTab = state.tabs[0]?.name ?? "";
  loading = "";
  render();
}

async function loadTabFiles() {
  fileModal = false;
  preview = null; previewCtx = null; listNote = "";
  loading = loadingLabel(fileTab || "files"); render();
  if (!fileTab) { tabFiles = []; loading = ""; render(); return; }
  try {
    tabFiles = invokeFn
      ? await invokeFn("list_tab_files", { slug: current.slug, tab: fileTab, subdir: fileSubdir })
      : demoTabFiles[fileTab] ?? [];
    thumbs = {};
    if (invokeFn) {
      const imgs = tabFiles.filter((f) => !f.is_dir && isImageName(f.name)).slice(0, 24);
      await Promise.all(imgs.map(async (f) => {
        try { const pv = await invokeFn!("preview_tab_file", { slug: current.slug, tab: fileTab, name: f.name, subdir: fileSubdir });
          if (pv.image) thumbs[f.name] = pv.image; } catch { /* thumb optional */ }
      }));
    }
  } catch (e) { tabFiles = []; listNote = String(e); }
  loading = "";
  render();
}

async function loadShared() {
  const request = ++sharedRequest;
  const folder = sharedFolder;
  const slug = current.slug;
  preview = null; previewCtx = null; listNote = "";
  sharedFiles = [];
  loading = loadingLabel(folder); render();
  try {
    const entries = invokeFn ? await invokeFn("list_shared", { slug, folder }) : demoShared[folder];
    if (request !== sharedRequest || slug !== current.slug || uiTab !== "shared") return;
    sharedFiles = entries;
  } catch (e) { if (request === sharedRequest) listNote = String(e); }
  if (request === sharedRequest) { loading = ""; render(); }
}
async function openTab(tab: UiTab) {
  if (!allowPreviewChange()) return;
  if (uiTab === "shared") { sharedRequest++; loading = ""; }
  uiTab = tab; preview = null; previewCtx = null;
  if (tab === "shared") {
    try { sharedLayout = localStorage.getItem(PREVIEW_LAYOUT_KEY + ".shared") === "modal" ? "modal" : "split"; }
    catch { sharedLayout = "split"; }
  }
  if (tab === "files") return loadTabFiles();
  if (tab === "shared") return loadShared();
  render();
}

async function act(cmd: string, args: Record<string, unknown>, demo: () => string | null) {
  try {
    if (invokeFn) state = await invokeFn(cmd, args);
    else {
      const out = demo();
      if (out === null) { setToast("Nothing to do there."); render(); return; }
      demoMd = out; state = demoState(current.slug);
    }
    setToast("");
  } catch (e) { setToast(String(e), "error"); }
  render();
}

async function writeClipboard(text: string) {
  try { await navigator.clipboard.writeText(text); }
  catch {
    const ta = document.createElement("textarea");
    ta.value = text; document.body.appendChild(ta); ta.select();
    try {
      if (!document.execCommand("copy")) throw new Error("Copy failed.");
    } finally { ta.remove(); }
  }
}

async function copyText(text: string) {
  try { await writeClipboard(text); }
  catch {
    setToast("Copy failed.", "error"); render(); return;
  }
  setToast("Copied.", "success"); render();
}

async function showPreview(kind: "tab" | "shared", name: string) {
  const location = kind === "tab" ? fileTab : sharedFolder;
  if (kind === "shared") {
    if (preview && dirtyPreview()
        && !window.confirm("Discard unsaved edits?")) return;
    preview = null;
  }
  previewCtx = { kind, location, name };
  const requestCtx = previewCtx;
  previewMode = isMarkdownName(name) ? "render" : "source";
  loading = loadingLabel(name); render();
  try {
    const result: Preview = invokeFn
      ? await invokeFn(kind === "tab" ? "preview_tab_file" : "preview_shared_file",
          kind === "tab" ? { slug: current.slug, tab: fileTab, name, subdir: fileSubdir }
                         : { slug: current.slug, folder: sharedFolder, name })
      : { title: name, text: demoText[name] ?? "", path: `demo://${location}/${name}`,
          editable: isTextName(name), image: null,
          note: demoText[name] ? "" : "Binary file — no text preview." };
    if (previewCtx !== requestCtx) return;
    preview = result;
  } catch (e) {
    if (previewCtx !== requestCtx) return;
    preview = { title: name, text: "", note: String(e), path: "", editable: false };
  }
  loading = "";
  previewJustOpened = kind !== "shared" || activeLayout() === "modal";
  render();
}

function showAgentsPreview() {
  previewCtx = { kind: "agents", location: current.slug, name: "AGENTS.md" };
  previewMode = "render";
  preview = { title: "AGENTS.md — assistant scope", text: state.agents_preview,
    note: "", path: "AGENTS.md", editable: false, image: null };
  previewJustOpened = true;
  render();
}

function closePreview(confirmUnsaved = true) {
  if (fileModal && uiTab === "files") {
    fileModal = false;
    if (previewMode === "edit" || dirtyPreview()) paneHidden = false;
    render();
    return;
  }
  if (!preview) return;

  if (confirmUnsaved && dirtyPreview()
      && !window.confirm("Discard unsaved edits?")) return;
  preview = null; previewCtx = null; previewMode = "source";
  render();
}

function setPreviewLayout(layout: PreviewLayout) {
  if (uiTab === "shared") {
    sharedLayout = layout;
    try { localStorage.setItem(PREVIEW_LAYOUT_KEY + ".shared", layout); } catch { /* private mode */ }
    previewJustOpened = layout === "modal";
    render(); return;
  }
  previewLayout = layout;
  try { localStorage.setItem(PREVIEW_LAYOUT_KEY, layout); } catch { /* private mode */ }
  render();
}

function setFiles(kind: "tab" | "shared", files: FileEntry[]) {
  if (kind === "tab") tabFiles = files; else sharedFiles = files;
}
function demoList(kind: "tab" | "shared", location: string): FileEntry[] {
  return kind === "tab" ? (demoTabFiles[location] ??= []) : demoShared[location as SharedFolder];
}
function demoMove(kind: "tab" | "shared", from: string, to: string, name: string) {
  const src = demoList(kind, from), dst = demoList(kind, to);
  if (dst.some((f) => f.name === name)) throw `${name} already exists in ${to} — not overwriting.`;
  const i = src.findIndex((f) => f.name === name);
  if (i < 0) throw `${name} no longer in ${from}.`;
  dst.push(src.splice(i, 1)[0]);
}

function askMoveAttachments(files: string[]) {
  const dialog = document.createElement("dialog");
  dialog.className = "handoff";
  dialog.innerHTML = `<form method="dialog"><h2>Move attachments to Read too?</h2>
    <ul class="rows">${files.map(f => `<li>${esc(f)}</li>`).join("")}</ul>
    <div class="handoffFoot"><button value="cancel">Cancel</button><button value="brief">Brief only</button>
    <button value="all" class="mini on">Move together</button></div></form>`;
  document.body.append(dialog);
  dialog.showModal();
  return new Promise<string>(resolve => {
    dialog.onclose = () => { resolve(dialog.returnValue === "cancel" ? "" : dialog.returnValue); dialog.remove(); };
  });
}

async function moveShared(name: string, dest: SharedFolder, confirm = true, record = true, attachments: string[] = []) {
  if (preview && dirtyPreview()) {
    setToast("Save or cancel editing before moving a file.", "error"); render(); return;
  }
  if (record && !sharedMoveTargets(sharedFolder).includes(dest)) {
    setToast("Choose a valid destination for this folder.", "error"); render(); return;
  }
  if (confirm && dest === "approved") {
    const slug = current.slug, folder = sharedFolder;
    const dialog = document.createElement("dialog");
    dialog.className = "handoff";
    dialog.setAttribute("aria-labelledby", "approvalHeading");
    dialog.innerHTML = `<form method="dialog"><h2 id="approvalHeading">Confirm approval</h2>
      <p>Approve <strong>${esc(name)}</strong> and move it to Approved?</p>
      <div class="handoffFoot"><button value="cancel" autofocus>Cancel</button>
        <button value="approve" class="mini on">Approve</button></div></form>`;
    document.body.append(dialog);
    const approved = await new Promise<boolean>(resolve => {
      dialog.onclose = () => { resolve(dialog.returnValue === "approve"); dialog.remove(); };
      dialog.showModal();
    });
    if (!approved || current.slug !== slug || sharedFolder !== folder) return;
  } else if (confirm && !window.confirm(`${moveLabel(dest)}: ${name}\n${sharedFolder} → ${dest}?`)) return;
  const from = sharedFolder;
  try {
    if (invokeFn) {
      const slug = current.slug;
      if (record && isMarkdownName(name) && dest === from + "/read") {
        const refs = await invokeFn("handoff_references", { slug, folder: from, name }) as string[];
        if (current.slug !== slug || sharedFolder !== from) return;
        if (refs.length) {
          const choice = await askMoveAttachments(refs);
          if (!choice || current.slug !== slug || sharedFolder !== from) return;
          if (choice === "all") attachments = refs;
        }
      }
      const entries = await invokeFn("move_shared", { slug, folder: from, name, dest, attachments });
      if (slug !== current.slug || from !== sharedFolder) return;
      sharedFiles = entries;
    }
    else { demoMove("shared", from, dest, name); sharedFiles = demoShared[from]; }
    preview = null; previewCtx = null;
    loading = "";
    if (record) lastUndo = { label: `Moved ${name} → ${dest}.`, undo: { type: "move-shared", name, from, to: dest, attachments } };
    setToast(`Moved ${name} → ${dest}.`, "success");
  } catch (e) { setToast(String(e), "error"); }
  render();
}

async function moveTabFile(name: string, destTab: string, confirm = true, record = true) {
  if (confirm && !window.confirm(`Move ${name}\n${fileTab} → ${destTab}?`)) return;
  const from = fileTab;
  try {
    if (invokeFn) tabFiles = await invokeFn("move_tab_file", { slug: current.slug, tab: from, name, destTab });
    else { demoMove("tab", from, destTab, name); tabFiles = demoTabFiles[from]; }
    preview = null; previewCtx = null;
    if (record) lastUndo = { label: `Moved ${name} → ${destTab}.`, undo: { type: "move-tab", name, from, to: destTab } };
    setToast(`Moved ${name} → ${destTab}.`, "success");
  } catch (e) { setToast(String(e), "error"); }
  render();
}

async function renameFile(kind: "tab" | "shared", name: string, newName: string, record = true) {
  const location = kind === "tab" ? fileTab : sharedFolder;
  try {
    if (invokeFn) setFiles(kind, await invokeFn("rename_file",
      { slug: current.slug, kind, location, name, newName }));
    else {
      const list = demoList(kind, location);
      if (list.some((f) => f.name === newName)) throw `${newName} already exists — not overwriting.`;
      const f = list.find((x) => x.name === name);
      if (!f) throw `${name} no longer there.`;
      f.name = newName;
      if (demoText[name] !== undefined) { demoText[newName] = demoText[name]; delete demoText[name]; }
      setFiles(kind, list);
    }
    preview = null; previewCtx = null;
    if (record) lastUndo = { label: `Renamed ${name} → ${newName}.`,
      undo: { type: "rename", kind, location, from: name, to: newName } };
    setToast(`Renamed ${name} → ${newName}.`, "success");
  } catch (e) { setToast(String(e), "error"); }
  render();
}

async function archiveFile(kind: "tab" | "shared", name: string, bucket: "archive" | "trash") {
  if (!window.confirm(`${bucket === "trash" ? "Trash" : "Archive"} ${name}? Recoverable via Undo.`)) return;
  const location = kind === "tab" ? fileTab : sharedFolder;
  try {
    let stored: string;
    if (invokeFn) {
      const r = await invokeFn("archive_file", { slug: current.slug, kind, location, name, bucket });
      setFiles(kind, r.files); stored = r.stored_name;
    } else {
      const list = demoList(kind, location);
      const i = list.findIndex((f) => f.name === name);
      if (i < 0) throw `${name} no longer there.`;
      stored = `${Date.now()}-${name}`;
      demoStored[stored] = list.splice(i, 1)[0];
      setFiles(kind, list);
    }
    preview = null; previewCtx = null;
    lastUndo = { label: `${bucket === "trash" ? "Trashed" : "Archived"} ${name}.`,
      undo: { type: "stored", kind, location, name, bucket, stored } };
    setToast(lastUndo.label, "success");
  } catch (e) { setToast(String(e), "error"); }
  render();
}

async function executeUndo() {
  if (!lastUndo) return;
  const u = lastUndo.undo; lastUndo = null;
  try {
    if (u.type === "move-shared") { sharedFolder = u.to; await moveShared(u.name, u.from, false, false, u.attachments); sharedFolder = u.from; await loadShared(); }
    else if (u.type === "move-tab") { fileTab = u.to; await moveTabFile(u.name, u.from, false, false); fileTab = u.from; await loadTabFiles(); }
    else if (u.type === "rename") {
      if (u.kind === "tab") fileTab = u.location; else sharedFolder = u.location as SharedFolder;
      await renameFile(u.kind, u.to, u.from, false);
    } else {
      if (invokeFn) setFiles(u.kind, await invokeFn("restore_file",
        { slug: current.slug, kind: u.kind, location: u.location, name: u.name, bucket: u.bucket, storedName: u.stored }));
      else {
        const f = demoStored[u.stored];
        if (!f) throw "Stored copy no longer there.";
        demoList(u.kind, u.location).push(f); delete demoStored[u.stored];
        setFiles(u.kind, demoList(u.kind, u.location));
      }
      setToast(`Restored ${u.name}.`, "success"); render();
    }
    if (!toast?.text.startsWith("Restored")) setToast("Undone.", "success");
  } catch (e) { setToast(String(e), "error"); }
  render();
}

async function copyContents(kind: "tab" | "shared", name: string) {
  try {
    const text = invokeFn
      ? await invokeFn("file_contents", { slug: current.slug, kind,
          location: kind === "tab" ? fileTab : sharedFolder, name, subdir: kind === "tab" ? fileSubdir : "" })
      : (demoText[name] ?? (() => { throw `${name} is not text.`; })());
    await copyText(text);
  } catch (e) { setToast(String(e), "error"); render(); }
}

async function copyPath(kind: "tab" | "shared", name: string) {
  try {
    const path = invokeFn
      ? await invokeFn("file_path", { slug: current.slug, kind,
          location: kind === "tab" ? fileTab : sharedFolder, name, subdir: kind === "tab" ? fileSubdir : "" })
      : `demo://${kind === "tab" ? fileTab : sharedFolder}/${name}`;
    await copyText(path);
  } catch (e) { setToast(String(e), "error"); render(); }
}

function fileRows(files: FileEntry[], kind: "tab" | "shared"): string {
  if (kind === "shared" && !files.length && sharedFolder === "outgoing") return `<ul class="rows"><li class="emptyState">No files yet. Drop files here or choose + New.</li></ul>`;
  if (!files.length) return `<ul class="rows"><li class="emptyState">${esc(emptyState(kind === "shared" ? `shared-${sharedFolder}` : "files"))}</li></ul>`;
  return `<ul class="rows">${files.map((f) => `
    <li tabindex="0" class="fileRow${previewCtx?.kind === kind && previewCtx.name === f.name ? " selected" : ""}" ${!f.is_dir ? `draggable="true" data-drag="${esc(f.name)}" data-drag-kind="${kind}"` : ""}
        data-ctx-kind="${kind}" data-ctx-name="${esc(f.name)}" data-ctx-size="${f.size}" data-ctx-dir="${f.is_dir}">
      ${kind === "tab" && thumbs[f.name] ? `<img class="thumb" src="${thumbs[f.name]}" alt="" />` : ""}
      <button class="linkBtn" ${f.is_dir && kind === "tab" ? `data-open-dir="${esc(f.name)}"` : `data-preview-kind="${kind}" data-preview-name="${esc(f.name)}"`}>${kind === "tab" ? "" : f.is_dir ? "▸ " : "· "}${esc(f.name)}</button>
      <span class="muted">${f.is_dir ? "folder" : formatSize(f.size)}</span>
      ${kind === "shared" && activeLayout() === "modal" && !f.is_dir
        ? sharedMoveTargets(sharedFolder).map((d) =>
            `<button class="mini" data-move-name="${esc(f.name)}" data-move-dest="${d}" title="Move to ${d}">${moveLabel(d)}</button>`).join("")
        : ""}
    </li>`).join("")}</ul>`;
}

function layoutToggleHtml(): string {
  const btn = (l: PreviewLayout, label: string) =>
    `<button class="mini ${activeLayout() === l ? "on" : ""}" data-layout="${l}" aria-pressed="${activeLayout() === l}">${label}</button>`;
  return `<span class="layoutToggle" role="group" aria-label="Preview layout">${btn("modal", "Modal")}${btn("split", "Split")}</span>`;
}

function previewInnerHtml(): string {
  if (!preview || !previewCtx) return "";
  const md = isMarkdownName(previewCtx.name);
  const draftText = previewDrafts.get(preview) ?? preview.text;
  const editableMd = md && preview.editable && !preview.note && !preview.image;
  const modeBtn = (m: typeof previewMode, label: string) =>
    `<button class="mini ${previewMode === m ? "on" : ""}" data-pmode="${m}">${label}</button>`;
  const body = preview.image
    ? `<div class="imgWrap"><img class="previewImg" src="${preview.image}" alt="${esc(preview.title)}" /></div>`
    : editableMd
    ? `${markdownEditor(draftText, previewMode === "render")}
       <div class="chips"><button id="saveBtn">Save (backup first)</button><span class="muted" id="draftState">${draftText !== preview.text ? "Unsaved changes" : ""}</span></div>`
    : previewMode === "edit"
    ? `<textarea id="editor" class="editor" rows="16">${esc(preview.text)}</textarea>
       <div class="chips"><button id="saveBtn">Save (backup first)</button></div>`
    : previewMode === "render" && md
      ? `<div class="md">${renderMarkdown(preview.text)}</div>`
      : md ? `<pre class="syntaxMd">${highlightMarkdown(preview.text)}</pre>`
      : preview.text ? `<pre>${esc(preview.text)}</pre>` : "";
  return `<div class="previewHead">
      <div><div class="label">${esc(preview.title)}</div>
      ${preview.path ? `<div class="muted previewPath">${esc(preview.path)}</div>` : ""}</div>
      <div class="chips previewBtns">
        ${preview.image ? "" : `${md ? modeBtn("render", "Render") : ""}${modeBtn("source", "Source")}`}
        ${md && preview.editable && previewCtx.kind === "shared" && previewCtx.location === "outgoing" && !preview.note ? `<button class="mini" id="attachOutgoing">Attach file</button><input type="file" hidden multiple id="chooseAttachment" />` : ""}
        ${previewCtx.kind === "shared" && previewCtx.location === sharedFolder && !preview.note ? sharedMoveTargets(sharedFolder).map(d =>
          `<button class="mini" data-move-name="${esc(previewCtx!.name)}" data-move-dest="${d}">${moveLabel(d)}</button>`).join("") : ""}
        ${preview.editable && !editableMd ? modeBtn("edit", "Edit") : ""}
        ${preview.text ? `<button class="mini" id="copyAllBtn">Copy all</button>` : ""}
        ${uiTab === "files" || uiTab === "settings" ? "" : layoutToggleHtml()}
        <button class="mini" id="closePreviewBtn" title="Close (Esc)">Close ✕</button>
      </div>
    </div>
    ${preview.note ? `<p class="status">${esc(preview.note)}</p>` : ""}${body}`;
}

/** Split mode: preview pane beside the list. Modal mode: nothing inline. */
function splitPreviewHtml(): string {
  if (!preview || (uiTab !== "files" && activeLayout() !== "split")) return "";
  return `<aside class="preview previewPane" aria-label="Preview">${previewInnerHtml()}</aside>`;
}

/** Modal mode: overlay dialog, backdrop/Esc/Close dismiss. */
function modalPreviewHtml(): string {
  if (!preview || !(uiTab === "files" ? fileModal : uiTab === "settings" || activeLayout() === "modal")) return "";
  return `<div class="modalBackdrop" id="modalBackdrop">
    <div class="modalCard preview" role="dialog" aria-modal="true" aria-label="${esc(preview.title)}">
      ${previewInnerHtml()}
    </div></div>`;
}

/** Wrap list (+ optional contact sheet) and, in split mode, the preview pane. */
function listWithPreviewHtml(listHtml: string): string {
  if (uiTab === "files") {
    const visible = !paneHidden && !fileModal;
    return `<div class="splitWrap">
      <div class="splitList">${listHtml}</div>
      <button id="paneToggle" aria-expanded="${visible}" title="${visible ? "Hide preview" : "Show preview"}" aria-label="${visible ? "Hide preview" : "Show preview"}">${visible ? "›" : "‹"}</button>
      ${visible ? splitPreviewHtml() || `<aside class="preview previewPane"><h2>Preview</h2><p class="muted">Select a file to preview it here.</p></aside>` : ""}
    </div>`;
  }
  if (!preview || activeLayout() !== "split") return listHtml;
  return `<div class="splitWrap"><div class="splitList">${listHtml}</div>${splitPreviewHtml()}</div>`;
}

function contactSheetHtml(): string {
  const imgs = tabFiles.filter((f) => !f.is_dir && thumbs[f.name]);
  if (!imgs.length) return "";
  return `<div class="sheet">${imgs.map((f) => `
    <button class="sheetCell" data-preview-kind="tab" data-preview-name="${esc(f.name)}" title="${esc(f.name)}">
      <img src="${thumbs[f.name]}" alt="${esc(f.name)}" /><span>${esc(f.name)}</span>
    </button>`).join("")}</div>`;
}
function ctxMenuHtml(): string {
  if (!ctxMenu) return "";
  const { kind, name } = ctxMenu;
  const stripped = stripTxtMarker(name);
  const inSubdir = kind === "tab" && !!fileSubdir;
  const moves = inSubdir ? "" : kind === "shared"
    ? sharedMoveTargets(sharedFolder).map((d) =>
        `<button data-ctx="move-shared" data-dest="${d}">${moveLabel(d)}</button>`).join("")
    : tabMoveTargets(state.tabs, fileTab).map((t) =>
        `<button data-ctx="move-tab" data-dest="${esc(t.name)}">Move → ${esc(t.name)}</button>`).join("");
  return `<div class="ctxMenu" style="left:${ctxMenu.x}px;top:${ctxMenu.y}px" role="menu">
    <button data-ctx="copy-path">Copy path</button>
    <button data-ctx="copy-name">Copy name</button>
    ${!ctxMenu.isDir && !isImageName(name) ? `<button data-ctx="copy-contents">Copy contents</button>` : ""}
    ${moves}
    ${inSubdir ? "" : `<button data-ctx="rename">Rename…</button>
    ${stripped ? `<button data-ctx="strip">Strip .txt → ${esc(stripped)}</button>` : ""}
    <button data-ctx="archive">Archive</button>
    <button data-ctx="trash">Trash</button>`}
    <button data-ctx="props">Properties</button>
  </div>`;
}

function sharedLabel(folder: SharedFolder) {
  return folder === "incoming/read" ? "Incoming · Read" : folder === "outgoing/read" ? "Outgoing · Read"
    : folder[0].toUpperCase() + folder.slice(1);
}

function sharedWorkspace() {
  const outgoing = sharedFolder === "outgoing";
  return `<div class="fileWorkspace sharedWorkspace">
    <nav class="folderRail" aria-label="Shared folders"><div class="chips">
      ${SHARED_FOLDERS.map(folder => `<button class="chip ${folder === sharedFolder ? "on" : ""}"
        data-shared="${folder}" aria-pressed="${folder === sharedFolder}"
        ${sharedMoveTargets(sharedFolder).includes(folder) ? `data-drop="${folder}"` : ""}>${esc(sharedLabel(folder))}</button>`).join("")}
    </div></nav>
    <div class="sharedCenter">
      <section class="mailList" ${outgoing ? 'id="outgoingList"' : ""}>
        <div class="fileHeading"><h2>${esc(sharedLabel(sharedFolder))}</h2>
          ${outgoing ? '<button id="newHandoff">+ New</button>' : ""}</div>
        ${outgoing ? '<div class="dropHint">Drop files here to copy to Outgoing</div>' : ""}
        ${listNote ? `<p class="status">${esc(listNote)}</p>` : ""}
        <div class="mailRows" data-folder="${sharedFolder}">${fileRows(sharedFiles, "shared")}</div>
        <div class="muted mailPath">${esc(state.shared_root ?? "Project root")}</div>
      </section>
      ${activeLayout() === "split" ? splitPreviewHtml() || '<aside class="preview previewPane"><h2>Preview</h2><p class="muted">Select a file to preview it here.</p></aside>' : ""}
    </div>
  </div>`;
}

function outgoingWorkspace() {
  const slug = current.slug;
  const outgoing = uiTab === "shared" && sharedFolder === "outgoing";
  return {
    slug, outgoing,
    async names() {
      if (!invokeFn) return demoShared.outgoing.map(f => f.name);
      const files = await invokeFn("list_shared", { slug, folder: "outgoing" }) as FileEntry[];
      return files.map(f => f.name);
    },
    async save(brief: object | null, attachments: object[]) {
      if (!invokeFn) throw new Error("Open AIDE desktop to save files.");
      await invokeFn("create_outgoing", { slug, brief, attachments });
      if (current.slug === slug && uiTab === "shared" && sharedFolder === "outgoing") {
        const entries = await invokeFn("list_shared", { slug, folder: "outgoing" }).catch(() => null);
        if (entries && current.slug === slug && uiTab === "shared" && sharedFolder === "outgoing") sharedFiles = entries;
      }
    },
    message(message: string, failed: boolean) {
      setToast(message, failed ? "error" : "success"); render();
    }
  };
}

function wireOutgoing() {
  const add = app.querySelector<HTMLButtonElement>("#newHandoff");
  if (add) add.onclick = () => newHandoff(outgoingWorkspace());
  const list = app.querySelector<HTMLElement>("#outgoingList");
  if (!list) return;
  list.ondragover = e => { e.preventDefault(); list.classList.add("receiving"); };
  list.ondragleave = e => {
    if (!list.contains(e.relatedTarget as Node | null)) list.classList.remove("receiving");
  };
  list.ondrop = e => {
    e.preventDefault();
    list.classList.remove("receiving");
    const files = Array.from(e.dataTransfer?.files ?? [], file => ({ file, name: file.name }));
    if (files.length) void receiveFiles(outgoingWorkspace(), files);
  };
}
function panelHtml(keep: { search: string }): string {
  switch (uiTab) {
    case "checklist": return `
      ${state.note ? `<p class="status">${esc(state.note)}</p>` : ""}
      <p class="status">Standard folder: TODO.md ${state.todo_exists ? "✓" : "missing"} · AGENTS.md ${state.agents_exists ? "✓" : "missing"} · milestones ${state.milestones.length ? state.milestones.map((m) => m.label).join(" ") : "none"}</p>
      <ul class="rows taskList">${state.items.map((i, index) => `<li class="${i.done ? "doneItem" : ""}">
        <label><input type="checkbox" data-task="${index}" ${i.done ? "checked" : ""} ${state.readonly_browse ? "disabled" : ""} />
          <span>${esc(i.text)}</span></label></li>`).join("") || `<li class="emptyState">${esc(emptyState("checklist"))}</li>`}</ul>
      ${state.total > 0 && !state.next ? `<p class="status">${esc(emptyState("checklist-done"))}</p>` : ""}`;
    case "files": return `
      <div class="fileWorkspace"><nav class="folderRail" aria-label="Project folders">
      <div class="chips">${state.tabs.map((t) =>
        `<button class="chip ${t.name === fileTab ? "on" : ""}" data-filetab="${esc(t.name)}" data-drop-tab="${esc(t.name)}">${esc(t.name)}${t.exists ? "" : " (missing)"}${t.readonly ? " · ro" : ""}</button>`).join("")
        || `<span class="muted">No tabs in config.</span>`}</div></nav>
      <section class="fileBrowser">
      ${fileSubdir ? `<div class="chips"><button class="chip" id="upDir">↑ Up</button><span class="muted">${esc(fileTab)} / ${esc(fileSubdir)}</span></div>` : ""}
      ${listNote ? `<p class="status">${esc(listNote)}</p>` : ""}
      <div class="fileHeading"><h2>${esc(fileSubdir || fileTab)}</h2><span class="muted">Double-click to open</span></div>
      ${listWithPreviewHtml(`<div class="fileColumns"><strong>Name</strong><strong>Size</strong></div>${contactSheetHtml()}${fileRows(tabFiles, "tab")}`)}
      <p class="status">Drag to a folder or right-click for file actions.</p></section></div>`;
    case "snippets": return snippetWorkspace();
    case "actions": return `
      <div class="actionWorkspace">
        <section class="commandColumn" aria-label="Project commands">
          <div class="actionHeading"><h2>Actions</h2><button id="addAction">+ Add action</button></div>
          ${state.actions.length ? `<ul class="rows">${state.actions.map(a => `<li class="fileRow">
            <div><strong>${esc(a.name)}</strong><span class="muted">${[
              a.readonly && "Read-only", a.detached && "Detached", a.confirm && "Confirmation required"
            ].filter(Boolean).join(" · ")}</span></div>
            <button class="mini" data-run-action="${esc(a.name)}" data-confirm="${a.confirm}">Run</button>
          </li>`).join("")}</ul>` : `<p class="muted">No actions configured for ${esc(current.name)}.</p>`}
          ${state.deploys.length ? `<h2>Deploy</h2>
            <ul class="rows">${state.deploys.map(d => `<li class="fileRow">
              <div><strong>${esc(d.name)}</strong><span class="muted">${esc(d.target)}</span></div>
              <button class="mini" data-deploy-dry="${esc(d.name)}">Dry-run</button>
              <button class="mini" data-deploy-run="${esc(d.name)}" ${deployReady(dryRunDone, d.name) ? "" : "disabled title=\"Dry-run first\""}>Deploy</button>
            </li>`).join("")}</ul>
            <p class="muted">Dry-run lists changes without sending files. Confirm to send only newer files using the configured SSH key.</p>` : ""}
          <div class="actionHeading"><h2>Housekeeping</h2><button id="addHousekeeping">+ Add housekeeping</button></div>
          ${state.housekeeping.length ? `<ul class="rows">${state.housekeeping.map(h => `<li class="fileRow">
            <div><strong>${esc(h.name)}</strong><span class="muted">${h.source_glob && h.dest ? esc(h.source_glob + " → " + h.dest) : ""}</span></div>
            <button class="mini" data-hk-run="${esc(h.name)}" data-confirm="${h.confirm}">Run</button>
            ${h.undo && hkUndo[h.name] ? `<button class="mini" data-hk-undo="${esc(h.name)}">Undo</button>` : ""}
          </li>`).join("")}</ul>` : '<p class="muted">No housekeeping configured.</p>'}
        </section>
        <section class="jobColumn">
          <h2>Jobs this session</h2>
          ${jobs.length ? `<ul class="rows">${jobs.map(j => `<li class="fileRow">
            <div><strong>${esc(j.label)}</strong><span class="muted">${esc(j.status)} · ${esc(j.started_label)}${j.detail ? " · " + esc(j.detail) : ""}</span></div>
            <button class="mini" data-job-log="${esc(j.id)}">Log</button>
          </li>`).join("")}</ul>` : '<p class="muted">No jobs yet.</p>'}
          ${logView ? `<div class="preview"><div class="previewHead"><strong>${esc(logView.title)}</strong>
            <button class="mini" id="closeLogBtn">Close ✕</button></div><pre>${esc(logView.text)}</pre></div>` : ""}
        </section>
      </div>`;
    case "settings": return `
      <div class="settingsOverview">
      <section class="settingsProject">
      <h2>Project · ${esc(current.name)}</h2>
      <div class="chips"><button id="openAgentsBtn" ${state.agents_exists ? "" : "disabled"}>AGENTS.md</button>
        <span class="muted">${state.agents_exists ? esc(current.name) + " · Assistant instructions" : esc(emptyState("agents"))}</span></div>
      <div class="chips"><button id="setupLayout" ${invokeFn ? "" : "disabled"}>Set up project folders</button><span class="muted">Create missing standard folders and starter files. Existing files are preserved.</span></div>
      <h2>Project folders</h2>
      <ul class="rows">
        ${state.tabs.map(tab => `<li>${esc(tab.name)}</li>`).join("")}
      </ul>
      <h2>Add folder</h2>
      <form id="projectFolder">
          <label>Folder action<select name="mode"><option value="create">Create subfolder</option><option value="link">Link existing folder</option></select></label>
          <label>Folder<input name="folder" aria-describedby="folderHint" required placeholder="drafts" /></label>
          <label>Files tab name<input name="tabName" required placeholder="Drafts" /></label>
          <button type="submit" ${invokeFn ? "" : "disabled"}>Add folder</button>
          <p id="folderHint" class="muted" aria-live="polite">Create one subfolder under the project root. Enter a name without path separators.</p>
          <output role="status"></output>
      </form>
      </section>
      <section class="settingsApp">
      <h2>Appearance</h2>
      <ul class="rows">
        <li tabindex="0" class="fileRow"><span class="linkBtn">Theme <span class="muted">system follows Windows</span></span>
          ${(["system", "dark", "light"] as const).map((t) =>
            `<button class="mini ${settings.theme === t ? "on" : ""}" data-theme="${t}" aria-pressed="${settings.theme === t}">${t}</button>`).join("")}</li>
        <li tabindex="0" class="fileRow"><span class="linkBtn">Density <span class="muted">row height</span></span>
          ${(["comfortable", "compact"] as const).map((d) =>
            `<button class="mini ${settings.density === d ? "on" : ""}" data-density="${d}" aria-pressed="${settings.density === d}">${d}</button>`).join("")}</li>
        <li tabindex="0" class="fileRow"><span class="linkBtn">Shared preview layout</span>${layoutToggleHtml()}</li>
      </ul>
      <h2>Keyboard shortcuts</h2>
      <ul class="rows keyGuide">${SHORTCUT_HELP.map((h) => `<li tabindex="0" class="fileRow">
        <span class="linkBtn"><kbd>${esc(h.keys)}</kbd></span><span class="muted">${esc(h.does)}</span></li>`).join("")}</ul>
      <h2>About</h2>
      <ul class="rows aboutPanel">
        <li tabindex="0"><strong>AIDE</strong> <span class="muted">v${APP_VERSION} · Adaptive Intelligence for Daily Efficiency in workspace</span></li>
        <li tabindex="0" class="muted">Local-first project hub. Standard folder: TODO.md (state) · AGENTS.md (assistant scope) · context/milestones/M{n}.md. No accounts, no telemetry; config is code-adjacent — only load configs you trust.</li>
        <li tabindex="0" class="muted">Project: ${esc(state.name)} (${esc(state.slug)}) · ${invokeFn ? "Tauri (real files)" : "browser demo data"}</li>
      </ul>
      </section>
      </div>`;
    case "shared": return sharedWorkspace();
  }
}

function localStamp(): string {
  const d = new Date(), pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}`;
}

function openJobForm(kind: "action" | "housekeeping") {
  if (!invokeFn) {
    setToast("Open AIDE desktop to save project configuration.", "error"); render(); return;
  }
  const invoke = invokeFn;
  const slug = current.slug;
  const housekeeping = kind === "housekeeping";
  const dialog = document.createElement("dialog");
  dialog.className = "handoff jobForm";
  dialog.setAttribute("aria-labelledby", "jobFormTitle");
  dialog.innerHTML = `<form>
    <h2 id="jobFormTitle">${housekeeping ? "Add housekeeping" : "Add action"}</h2>
    <span class="muted">Project · ${esc(current.name)}</span>
    <label>Name<input name="name" required autofocus placeholder="${housekeeping ? "Archive Markdown drafts" : "Git status"}" /></label>
    ${housekeeping ? `
      <label>Source folder<input name="source" required placeholder="drafts" /></label>
      <label>Filename pattern<input name="pattern" required placeholder="*.md" /></label>
      <label>Destination folder<input name="dest" required placeholder="archive" /></label>
      <p class="jobSummary" aria-live="polite"></p>
      <span class="muted">Confirmation and Undo are enabled. Existing files are never replaced.</span>` : `
      <label>Program<input name="program" required placeholder="git" /></label>
      <label>Arguments · one per line<textarea name="args" rows="3" placeholder="status&#10;--short"></textarea></label>
      <label>Working folder (optional)<input name="cwd" placeholder="Project root" /></label>
      <label class="jobCheck"><input type="checkbox" name="confirm" checked />Confirm before running</label>
      <label class="jobCheck"><input type="checkbox" name="readonly" />Label as read-only</label>
      <label class="jobCheck"><input type="checkbox" name="detached" />Launch without waiting for exit</label>
      <label>Timeout in minutes (optional)<input type="number" name="minutes" min="1" max="1440" /></label>
      <p class="jobSummary"></p>`}
    <span class="muted">Saving updates the project TOML and creates a backup. Run starts the job separately.</span>
    <output role="alert"></output>
    <div class="handoffFoot"><button type="button" id="cancelJob">Cancel</button>
      <button class="mini on" type="submit">${housekeeping ? "Save housekeeping" : "Save action"}</button></div>
  </form>`;
  document.body.append(dialog);
  const form = dialog.querySelector("form")!;
  const error = form.querySelector("output")!;
  const summary = form.querySelector(".jobSummary")!;
  const input = (key: string) => form.elements.namedItem(key) as HTMLInputElement;
  const value = (key: string) => input(key).value.trim();
  function draft() {
    const name = value("name");
    if (housekeeping) {
      const source = value("source"), pattern = value("pattern"), dest = value("dest");
      summary.textContent = `Move ${pattern || "matching files"} from ${source || "the source folder"} to ${dest || "the destination folder"}.`;
      return { kind, name, source, pattern, dest };
    }
    const detached = input("detached").checked;
    input("minutes").disabled = detached;
    const args = input("args").value.split(/\r?\n/).filter(line => line.trim().length);
    const command = [value("program"), ...args];
    summary.textContent = "Command: " + command.map(arg => JSON.stringify(arg)).join(" ");
    return { kind, name, command, cwd: value("cwd") || null, detached,
      readonly: input("readonly").checked, confirm: input("confirm").checked,
      timeout_minutes: detached || !value("minutes") ? null : Number(value("minutes")) };
  }
  draft();
  form.oninput = () => { draft(); error.textContent = ""; };
  let saving = false;
  dialog.oncancel = e => { if (saving) e.preventDefault(); };
  dialog.onclose = () => dialog.remove();
  form.querySelector<HTMLButtonElement>("#cancelJob")!.onclick = () => dialog.close();
  form.onsubmit = async event => {
    event.preventDefault();
    if (saving) return;
    const job = draft();
    const controls = form.querySelectorAll<HTMLInputElement | HTMLButtonElement | HTMLTextAreaElement>("input,textarea,button");
    saving = true;
    controls.forEach(c => c.disabled = true);
    try {
      await invoke("add_project_job", { slug, draft: job });
      dialog.close();
      if (current.slug === slug) {
        setToast(`${job.name} saved.`, "success");
        await refresh();
      }
    } catch (e) {
      saving = false;
      controls.forEach(c => c.disabled = false);
      draft();
      error.textContent = String(e);
    }
  };
  dialog.showModal();
}

async function pollJobsNotifications() {
  if (!invokeFn) return;
  try {
    const revision = notificationRevision;
    const [nextJobs, nextNotes] = await Promise.all([
      invokeFn("list_jobs", { slug: current.slug }) as Promise<JobInfo[]>,
      invokeFn("notifications_poll", { slug: current.slug }) as Promise<NotificationInfo[]>,
    ]);
    if (revision !== notificationRevision) return;
    const doneToast = finishedToast(jobs, nextJobs);
    for (const j of nextJobs)
      if (j.status === "done" && j.label.endsWith(" (dry-run)"))
        dryRunDone[j.label.slice(0, -" (dry-run)".length)] = true;
    const changed = JSON.stringify([nextJobs, nextNotes]) !== JSON.stringify([jobs, notifications]);
    jobs = nextJobs; notifications = nextNotes;
    if (doneToast) setToast(doneToast, "success");
    const ae = document.activeElement as HTMLElement | null;
    const typing = ae && (ae.tagName === "TEXTAREA" ||
      (ae.tagName === "INPUT" && !["capture", "snipSearch"].includes(ae.id)));
    if (changed && !typing && !ae?.isContentEditable && !dirtyPreview() && previewMode !== "edit") render();
  } catch { /* poll is best-effort; next tick retries */ }
}

function demoJob(label: string, onDone?: () => void) {
  const job: JobInfo = { id: `demo${Date.now()}`, slug: current.slug, label,
    status: "running", log_name: `run-demo-${localStamp()}.log`,
    started_label: localStamp(), detail: "" };
  jobs = [job, ...jobs]; render();
  setTimeout(() => {
    job.status = "done"; job.detail = "demo";
    notifications = [{ id: `n${Date.now()}`, kind: "job", title: `${label}: done`,
      body: "demo", read: false, created_label: localStamp() }, ...notifications];
    setToast(`${label}: done. Log ${job.log_name}`, "success");
    onDone?.(); render();
  }, 800);
}

async function startJob(cmd: string, name: string, demoDone?: () => void) {
  try {
    if (invokeFn) {
      const job = await invokeFn(cmd, { slug: current.slug, name, stamp: localStamp() }) as JobInfo;
      jobs = [job, ...jobs.filter((j) => j.id !== job.id)];
      setToast(`${name} running. Log ${job.log_name}`, "success");
      render();
      setTimeout(pollJobsNotifications, 1500);
    } else demoJob(cmd === "deploy_dry_run" ? `${name} (dry-run)` : name, demoDone);
  } catch (e) { setToast(String(e), "error"); render(); }
}

async function runHousekeeping(name: string, undo: boolean) {
  try {
    if (invokeFn) {
      const r = await invokeFn(undo ? "undo_housekeeping" : "run_housekeeping",
        { slug: current.slug, name });
      hkUndo[name] = !undo && r.can_undo;
      setToast(`${name}: ${r.moved.length} moved${r.skipped.length ? `, skipped ${r.skipped.join(", ")}` : ""}.`, "success");
      notifications = await invokeFn("notifications_list");
    } else { hkUndo[name] = !undo; setToast(`${name}: 0 moved (demo).`, "success"); }
  } catch (e) { setToast(String(e), "error"); }
  render();
}

async function openLog(job: JobInfo) {
  try {
    const text = invokeFn
      ? await invokeFn("job_log", { slug: current.slug, logName: job.log_name })
      : `${job.label} demo log\n— done`;
    logView = { title: job.log_name, text };
  } catch (e) { setToast(String(e), "error"); }
  render();
}

function nextSummary(task: string) {
  if (task.length <= 95) return esc(task);
  const parts = task.split(/\s+—\s+|\n/);
  const action = parts.find(part => /^(check|run|open|review|verify)\s/i.test(part));
  const title = action ? action.split(/\.\s+/)[0] : parts[0];
  const summary = title.length > 95 ? title.slice(0, 95).replace(/\s+\S*$/, "") + "…" : title;
  return `${esc(summary)}<details id="taskDetails" ${expandedTask === task ? "open" : ""}><summary>Details</summary>${esc(task)}</details>`;
}

function render() {
  const previousList = app.querySelector(".snippetList");
  if (previousList && snippetProject === current.slug) snippetScroll = previousList.scrollTop;
  const oldMail = app.querySelector<HTMLElement>(".mailRows");
  const mailScroll = oldMail?.dataset.folder === sharedFolder ? oldMail.scrollTop : 0;
  const fileScroll = app.querySelector(".fileBrowser .splitList")?.scrollTop ?? 0;
  const keep = {
    capture: document.querySelector<HTMLInputElement>("#capture")?.value ?? "",
    search: document.querySelector<HTMLInputElement>("#snipSearch")?.value ?? "",
    editor: previewMode === "edit"
      ? document.querySelector<HTMLTextAreaElement>("#editor")?.value ?? null : null,
  };
  const tabBtn = (id: UiTab, label: string, badge = "") =>
    `<button role="tab" aria-selected="${uiTab === id}" class="tabBtn ${uiTab === id ? "on" : ""}" data-uitab="${id}">${label}${badge ? ` <span class="badge">${badge}</span>` : ""}</button>`;
  app.innerHTML = `
  <div class="pinned">
  <header>
    <img class="logo" src="/logo.png" alt="AIDE" />
    <strong class="srOnly">AIDE</strong>
    <select id="picker" aria-label="Project">
      ${projects.map((p) => `<option value="${p.slug}" ${p.slug === current.slug ? "selected" : ""}>${esc(p.name)}${p.ok ? "" : " ⚠"}</option>`).join("")}
      <option value="+existing" ${invokeFn ? "" : "disabled"}>+ Add existing project</option>
      <option value="+new" ${invokeFn ? "" : "disabled"}>+ New project</option>
    </select>
    ${state.milestones.length ? `<select id="milestone" aria-label="Milestone">
      <option value="" ${viewing === null ? "selected" : ""}>Current${state.current_milestone ? ` (M${state.current_milestone})` : ""}</option>
      ${state.milestones.map((m) => `<option value="${m.n}" ${viewing === m.n ? "selected" : ""}>${m.label}${m.current ? " · current" : ""}</option>`).join("")}
    </select>` : `<button id="addMilestones">+ Add milestones</button>`}
    <div class="headerNow"><span class="label">NOW</span> ${esc(nowText(jobs))}</div>
    <span class="timer" id="timer" title="Session">00:00</span>
    <button id="bellBtn" aria-label="Notifications" aria-expanded="${bellOpen}">Notifications${unreadCount(notifications) ? ` <span class="badge bellBadge">${unreadCount(notifications)}</span>` : ""}</button>
  </header>
  ${bellOpen ? `<section class="bellPanel" aria-label="Notifications">
    <div class="chips"><strong>Notifications</strong>
      <button class="mini" id="markReadBtn">Mark all read</button>
      <button class="mini" id="clearNotesBtn" ${notifications.length ? "" : "disabled"}>Clear</button>
      <button class="mini" id="closeBellBtn">Close \u2715</button></div>
    <ul class="rows">${notifications.map((n) => `<li tabindex="0" class="${n.read ? "doneItem" : ""}">
      <div>${esc(n.title)} <span class="muted">${esc(n.body)} · ${esc(n.created_label)}</span></div>
      <button class="dismissNote" data-dismiss-note="${esc(n.id)}" aria-label="Dismiss ${esc(n.title)}" title="Dismiss">×</button></li>`).join("")
      || `<li class="emptyState">${esc(emptyState("notifications"))}</li>`}</ul>
  </section>` : ""}
  <section class="strip">

    <div class="next"><div class="label">NEXT · ${state.done}/${state.total} · ${esc(state.source_label)}${state.readonly_browse ? " · read-only browse" : ""}</div>
    <div class="nextText">${nextSummary(state.next ?? "All clear")}</div></div>
    <div class="btns">
      <button id="doneBtn" title="Done (Alt+D)" ${!state.next || state.readonly_browse ? "disabled" : ""}>✓ Done</button>
      <button id="skipBtn" title="Skip (Alt+S)" ${!state.next || state.readonly_browse ? "disabled" : ""}>Skip ↓</button>
    </div>
  </section>
  <div class="captureRow">
    <input id="capture" placeholder="Quick capture → TODO.md (Enter · Ctrl+K)" value="${esc(keep.capture)}" />
    <button id="captureBtn">Capture</button>
  </div>
  ${loading ? `<p class="status loading" role="status" aria-live="polite"><span class="spinner" aria-hidden="true"></span>${esc(loading)}</p>` : ""}
  ${toast ? `<p class="toast toast-${toast.kind}" role="${toast.kind === "error" ? "alert" : "status"}">${esc(toast.text)}${lastUndo ? ` <button class="mini" id="undoBtn">Undo</button>` : ""} <button class="mini" id="toastClose" aria-label="Dismiss">✕</button></p>` : ""}
  ${current.errors.length ? `<p class="err">${current.errors.map(esc).join("<br>")}</p>` : ""}
  ${current.warnings.length ? `<p class="warn">${current.warnings.map(esc).join("<br>")}</p>` : ""}
  <nav class="tabs" role="tablist">
    ${tabBtn("checklist", "Checklist", `${state.done}/${state.total}`)}
    ${tabBtn("files", "Files")}
    ${tabBtn("snippets", "Snippets", String(availableSnippets().length))}

    ${tabBtn("shared", "Shared")}
    ${tabBtn("actions", "Actions", runningJobs(jobs).length ? `${runningJobs(jobs).length} running` : "")}
    ${tabBtn("settings", "Settings")}
  </nav>
  </div>
  <main class="panel ${uiTab === "checklist" ? "taskPanel" : ""}" ${loading ? `aria-busy="true"` : ""}>${panelHtml(keep)}</main>
  ${uiTab === "checklist" ? `<footer class="taskSummary">
    <span>☷ &nbsp; ${state.total} total</span><span>${state.done} done</span><span>${state.total - state.done} remaining</span>
    <span>AIDE v${APP_VERSION}</span>
  </footer>` : ""}${modalPreviewHtml()}${ctxMenuHtml()}`;
  tick();
  if (preview && previewCtx && app.querySelector("#editor")) {
    const doc = preview;
    const markdown = isMarkdownName(previewCtx.name);
    const content = markdown ? previewDrafts.get(doc) ?? doc.text : keep.editor ?? doc.text;
    bindMarkdownEditor(app, content, text => {
      if (text === doc.text) previewDrafts.delete(doc); else previewDrafts.set(doc, text);
      const status = app.querySelector("#draftState");
      if (status) status.textContent = text === doc.text ? "" : "Unsaved changes";
    });
  }
  if (previewJustOpened) {
    previewJustOpened = false;
    document.querySelector<HTMLButtonElement>("#closePreviewBtn")?.focus();
  }
  document.querySelector<HTMLSelectElement>("#picker")!.onchange = (e) => {
    const picker = e.target as HTMLSelectElement;
    if (!allowPreviewChange()) { picker.value = current.slug; return; }
    if (picker.value === "+new" || picker.value === "+existing") {
      const importing = picker.value === "+existing";
      picker.value = current.slug;
      newWorkspace(async slug => {
        try {
          projects = await invokeFn!("list_projects") as ProjectInfo[];
          const project = projects.find(p => p.slug === slug);
          if (!project) throw new Error("Project saved. Reopen AIDE to refresh the project list.");
          sharedFolder = "incoming"; sharedFiles = []; lastUndo = null;
          current = project;
          rememberProject();
          viewing = null; fileTab = ""; fileSubdir = ""; dryRunDone = {}; logView = null; jobs = [];
          await openTab("checklist");
          await refresh();
          await pollJobsNotifications();
        } catch (err) { setToast(String(err), "error"); render(); }
      }, importing);
      return;
    }
    sharedFolder = "incoming";
    sharedFiles = [];
    lastUndo = null;
    current = projects.find((p) => p.slug === (e.target as HTMLSelectElement).value) ?? current;
    rememberProject();
    viewing = null; preview = null; previewCtx = null; fileSubdir = ""; dryRunDone = {}; logView = null; jobs = [];
    refresh().then(() => { if (uiTab === "files") loadTabFiles(); if (uiTab === "shared") loadShared(); pollJobsNotifications(); });
  };
  const addMilestones = app.querySelector<HTMLButtonElement>("#addMilestones");
  if (addMilestones) addMilestones.onclick = () => {
    const dialog = document.createElement("dialog");
    dialog.className = "handoff";
    dialog.innerHTML = `<form><h2>Add milestones</h2><label>First milestone title<input required autofocus placeholder="First working version" /></label>
      <p>The first milestone becomes current. TODO.md stays in place.</p><output role="alert"></output>
      <div class="handoffFoot"><button type="button">Cancel</button><button type="submit" class="mini on">Create milestone</button></div></form>`;
    const slug = current.slug;
    document.body.append(dialog);
    dialog.onclose = () => dialog.remove();
    dialog.querySelector("button")!.onclick = () => dialog.close();
    dialog.querySelector("form")!.onsubmit = async event => {
      event.preventDefault();
      const submit = dialog.querySelector<HTMLButtonElement>("[type=submit]")!;
      submit.disabled = true;
      try {
        if (!invokeFn) throw new Error("Open the desktop app to create a milestone.");
        const title = dialog.querySelector("input")!.value.trim();
        const result = await invokeFn("add_milestone", { slug, title });
        dialog.close();
        if (current.slug === slug) { viewing = null; state = result; await openTab("checklist"); }
      } catch (e) { dialog.querySelector("output")!.textContent = String(e); submit.disabled = false; }
    };
    dialog.showModal();
  };
  const milestonePicker = document.querySelector<HTMLSelectElement>("#milestone");
  if (milestonePicker) milestonePicker.onchange = (e) => {
    if (!allowPreviewChange()) { milestonePicker.value = viewing === null ? "" : String(viewing); return; }
    const v = (e.target as HTMLSelectElement).value;
    viewing = v === "" ? null : parseInt(v, 10); refresh();
  };
  document.querySelector<HTMLButtonElement>("#doneBtn")!.onclick = () =>
    act("checklist_done", { slug: current.slug, milestone: viewing }, () => applyDone(demoMd));
  document.querySelector<HTMLButtonElement>("#skipBtn")!.onclick = () =>
    act("checklist_skip", { slug: current.slug, milestone: viewing }, () => applySkip(demoMd));
  app.querySelectorAll<HTMLInputElement>("[data-task]").forEach((box) => {
    box.onchange = async () => {
      const index = Number(box.dataset.task);
      const { text, done } = state.items[index];
      const list = box.closest("ul")!;
      const scroll = list.scrollTop;
      list.querySelectorAll("input").forEach(input => input.disabled = true);
      await act("checklist_toggle", { slug: current.slug, milestone: viewing, index, expected: text, done }, () => {
        const lines = demoMd.split("\n");
        const { line } = parseChecklist(demoMd)[index];
        lines[line] = lines[line].replace(/\[[ xX]?\]/, done ? "[ ]" : "[x]");
        return lines.join("\n");
      });
      const updated = app.querySelector<HTMLInputElement>(`[data-task="${index}"]`);
      if (updated) {
        updated.closest("ul")!.scrollTop = scroll;
        updated.focus({ preventScroll: true });
      }
    };
  });
  const capture = document.querySelector<HTMLInputElement>("#capture")!;
  const doCapture = () => {
    const text = capture.value;
    if (!text.trim()) return;
    capture.value = "";
    act("quick_capture", { slug: current.slug, text }, () => applyCapture(demoMd, text));
  };
  document.querySelector<HTMLButtonElement>("#captureBtn")!.onclick = doCapture;
  capture.onkeydown = (e) => { if (e.key === "Enter") doCapture(); };
  app.querySelectorAll<HTMLButtonElement>("[data-uitab]").forEach((b) =>
    b.onclick = () => openTab(b.dataset.uitab as UiTab));
  app.querySelectorAll<HTMLButtonElement>("[data-filetab]").forEach((b) =>
    b.onclick = () => { if (!allowPreviewChange()) return; fileTab = b.dataset.filetab!; fileSubdir = ""; loadTabFiles(); });
  wireOutgoing();
  const mailRows = app.querySelector<HTMLElement>(".mailRows");
  if (mailRows) {
    mailRows.scrollTop = mailScroll;
    mailRows.querySelectorAll<HTMLElement>(".fileRow").forEach(row => {
      row.onclick = event => {
        if (!(event.target as Element).closest("button")) row.querySelector<HTMLButtonElement>("[data-preview-name]")?.click();
      };
    });
  }
  app.querySelectorAll<HTMLButtonElement>("[data-shared]").forEach((b) =>
    b.onclick = () => {
      if (preview && dirtyPreview()
          && !window.confirm("Discard unsaved edits?")) return;
      sharedFolder = b.dataset.shared as SharedFolder; loadShared();
    });
  app.querySelectorAll<HTMLButtonElement>("[data-open-dir]").forEach((b) =>
    b.onclick = () => { if (!allowPreviewChange()) return; fileSubdir = joinSubdir(fileSubdir, b.dataset.openDir!); loadTabFiles(); });
  const upDir = document.querySelector<HTMLButtonElement>("#upDir");
  if (upDir) upDir.onclick = () => { if (!allowPreviewChange()) return; fileSubdir = parentSubdir(fileSubdir); loadTabFiles(); };
  app.querySelectorAll<HTMLButtonElement>("[data-preview-name]").forEach((b) =>
    b.onclick = (event) => {
      const name = b.dataset.previewName!;
      if (uiTab !== "files") return showPreview(b.dataset.previewKind as "tab" | "shared", name);
      clearTimeout(pendingFileClick);
      const open = (modal: boolean) => {
        if (!b.isConnected) return;
        if (previewCtx?.name === name && preview) {
          previewJustOpened = modal;
          fileModal = modal;
          if (!modal) paneHidden = false;
          render();
          return;
        }

        if (preview && dirtyPreview()
            && !window.confirm("Discard unsaved edits?")) return;
        fileModal = modal;
        if (!modal) paneHidden = false;
        preview = null;
        void showPreview("tab", name);
      };
      if (event.detail === 1) pendingFileClick = window.setTimeout(() => open(false), 300);
      else open(event.detail >= 2);
    });
  const taskDetails = app.querySelector<HTMLDetailsElement>("#taskDetails");
  if (taskDetails) taskDetails.ontoggle = () => {
    if (taskDetails.isConnected) expandedTask = taskDetails.open ? state.next ?? "" : "";
  };
  const fileList = app.querySelector<HTMLElement>(".fileBrowser .splitList");
  if (fileList) fileList.scrollTop = fileScroll;
  const paneToggle = app.querySelector<HTMLButtonElement>("#paneToggle");
  if (paneToggle) paneToggle.onclick = () => {
    if (!paneHidden && (previewMode === "edit" || dirtyPreview())) {
      setToast("Save or cancel editing before hiding the preview.");
      render();
      return;
    }
    paneHidden = !paneHidden;
    render();
    app.querySelector<HTMLButtonElement>("#paneToggle")?.focus();
  };
  app.querySelectorAll<HTMLButtonElement>("[data-move-name]").forEach((b) =>
    b.onclick = () => moveShared(b.dataset.moveName!, b.dataset.moveDest as SharedFolder));
  const sharedTab = app.querySelector<HTMLElement>("[data-uitab=shared]");
  if (sharedTab && uiTab === "files") {
    sharedTab.ondragover = e => { e.preventDefault(); sharedTab.classList.add("dragOver"); };
    sharedTab.ondragleave = () => sharedTab.classList.remove("dragOver");
    sharedTab.ondrop = e => {
      e.preventDefault(); sharedTab.classList.remove("dragOver");
      try {
        const item = JSON.parse(e.dataTransfer?.getData("text/plain") ?? "{}");
        if (item.kind === "tab" && item.name)
          void receiveFiles(outgoingWorkspace(), [{ name: item.name, tab: fileTab, source: item.name, subdir: fileSubdir }]);
      } catch { /* external files use the native drop handler */ }
    };
  }
  // Drag rows onto chips: shared folders + config tabs.
  app.querySelectorAll<HTMLElement>("[data-drag]").forEach((el) => {
    el.ondragstart = (e) => e.dataTransfer?.setData("text/plain",
      JSON.stringify({ kind: el.dataset.dragKind, name: el.dataset.drag }));
  });
  const dropWire = (sel: string, fn: (name: string, dest: string) => void, kind: string) =>
    app.querySelectorAll<HTMLElement>(sel).forEach((el) => {
      el.ondragover = (e) => { e.preventDefault(); el.classList.add("dragOver"); };
      el.ondragleave = () => el.classList.remove("dragOver");
      el.ondrop = (e) => {
        e.preventDefault(); el.classList.remove("dragOver");
        try {
          const d = JSON.parse(e.dataTransfer?.getData("text/plain") ?? "{}");
          const dest = el.dataset.drop ?? el.dataset.dropTab ?? "";
          if (d.name && d.kind === kind && dest) fn(d.name, dest);
        } catch { /* not our drag */ }
      };
    });
  dropWire("[data-drop]", (name, dest) => { if (dest !== sharedFolder) moveShared(name, dest as SharedFolder); }, "shared");
  dropWire("[data-drop-tab]", (name, dest) => { if (!fileSubdir && dest !== fileTab) moveTabFile(name, dest); }, "tab");
  // Context menu on file rows.
  app.querySelectorAll<HTMLElement>("[data-ctx-name]").forEach((el) => {
    el.oncontextmenu = (e) => {
      e.preventDefault();
      ctxMenu = { x: e.clientX, y: e.clientY, kind: el.dataset.ctxKind as "tab" | "shared",
        name: el.dataset.ctxName!, size: Number(el.dataset.ctxSize ?? 0),
        isDir: el.dataset.ctxDir === "true" };
      render();
    };
  });
  app.querySelectorAll<HTMLButtonElement>("[data-ctx]").forEach((b) => b.onclick = () => {
    if (!ctxMenu) return;
    const { kind, name, size, isDir } = ctxMenu; ctxMenu = null;
    switch (b.dataset.ctx) {
      case "copy-path": copyPath(kind, name); break;
      case "copy-name": copyText(name); break;
      case "copy-contents": copyContents(kind, name); break;
      case "move-shared": moveShared(name, b.dataset.dest as SharedFolder); break;
      case "move-tab": moveTabFile(name, b.dataset.dest!); break;
      case "rename": {
        const nn = window.prompt("New name", name);
        if (nn && nn !== name) renameFile(kind, name, nn); else render();
        break;
      }
      case "strip": { const nn = stripTxtMarker(name); if (nn) renameFile(kind, name, nn); break; }
      case "archive": archiveFile(kind, name, "archive"); break;
      case "trash": archiveFile(kind, name, "trash"); break;
      case "props":
        setToast(`${name} · ${isDir ? "folder" : formatSize(size)} · ${kind === "tab" ? fileTab : sharedFolder}`, "success");
        render(); break;
    }
  });
  const undoBtn = document.querySelector<HTMLButtonElement>("#undoBtn");
  if (undoBtn) undoBtn.onclick = () => executeUndo();
  const toastClose = document.querySelector<HTMLButtonElement>("#toastClose");
  if (toastClose) toastClose.onclick = () => { setToast(""); lastUndo = null; render(); };
  const setup = app.querySelector<HTMLButtonElement>("#setupLayout");
  if (setup) setup.onclick = async () => {
    if (!invokeFn || !window.confirm(`Set up ${current.name}? Create missing root files and folders and keep existing milestone folders in place. Also create handoff folders in ${state.shared_root ?? "the project root"}.`)) return;
    setup.disabled = true;
    try {
      await invokeFn("setup_project_layout", { slug: current.slug });
      setToast("Project folders ready.", "success");
      await refresh();
    } catch (e) { setToast(String(e), "error"); render(); }
  };
  const folderForm = app.querySelector<HTMLFormElement>("#projectFolder");
  if (folderForm) {
    const mode = folderForm.querySelector<HTMLSelectElement>("[name=mode]")!;
    const folder = folderForm.querySelector<HTMLInputElement>("[name=folder]")!;
    const hint = folderForm.querySelector<HTMLElement>("#folderHint")!;
    mode.onchange = () => {
      const link = mode.value === "link";
      folder.placeholder = link ? "context/research" : "drafts";
      hint.textContent = link
        ? "Enter an existing folder’s relative path or an absolute path within an allowed root."
        : "Create one subfolder under the project root. Enter a name without path separators.";
    };
  }
  if (folderForm) folderForm.onsubmit = async (event) => {
    event.preventDefault();
    if (!invokeFn) return;
    const data = new FormData(folderForm);
    const slug = current.slug;
    const name = String(data.get("tabName")).trim();
    const submit = folderForm.querySelector("button")!;
    submit.disabled = true;
    try {
      await invokeFn("add_project_folder", { slug, name, folder: data.get("folder"), create: data.get("mode") === "create" });
      if (current.slug !== slug) return;
      setToast(`${name} added to Files.`);
      await refresh();
    } catch (error) {
      folderForm.querySelector("output")!.textContent = String(error);
      submit.disabled = false;
    }
  };
  app.querySelectorAll<HTMLButtonElement>("[data-theme]").forEach((b) =>
    b.onclick = () => { settings = { ...settings, theme: b.dataset.theme as Settings["theme"] }; saveSettings(); });
  app.querySelectorAll<HTMLButtonElement>("[data-density]").forEach((b) =>
    b.onclick = () => { settings = { ...settings, density: b.dataset.density as Settings["density"] }; saveSettings(); });
  app.querySelectorAll<HTMLButtonElement>("[data-pmode]").forEach((b) =>
    b.onclick = () => { previewMode = b.dataset.pmode as typeof previewMode; render(); });
  const attach = app.querySelector<HTMLButtonElement>("#attachOutgoing");
  const choose = app.querySelector<HTMLInputElement>("#chooseAttachment");
  if (attach && choose && previewCtx && preview) {
    const slug = current.slug, ctx = previewCtx, expected = preview.text;
    attach.onclick = () => {
      if (dirtyPreview()) {
        setToast("Save the brief before attaching files.", "error"); render(); return;
      }
      choose.click();
    };
    choose.onchange = async () => {
      const files = Array.from(choose.files ?? []);
      if (!files.length || !invokeFn) return;
      attach.disabled = true;
      try {
        const attachments = [];
        for (const file of files) {
          attachments.push({ name: file.name, bytes: Array.from(new Uint8Array(await file.arrayBuffer())) });
        }
        if (current.slug !== slug || previewCtx !== ctx) return;
        if (dirtyPreview()) throw new Error("Save your edits before attaching files.");
        const updated = await invokeFn("attach_outgoing", { slug, name: ctx.name, expected, attachments });
        if (current.slug !== slug || previewCtx !== ctx) return;
        const latest = editorValue();
        preview = updated;
        if (latest !== null && latest !== expected) previewDrafts.set(updated, latest + updated.text.slice(expected.length));
        previewMode = "render";
        sharedFiles = await invokeFn("list_shared", { slug, folder: "outgoing" });
        setToast("Attached files and appended SEE references.", "success");
      } catch (e) { setToast(String(e), "error"); }
      render();
    };
  }
  const copyAll = document.querySelector<HTMLButtonElement>("#copyAllBtn");
  if (copyAll && previewCtx) copyAll.onclick = () =>
    dirtyPreview() ? copyText(editorValue()!) :
    previewCtx!.kind === "agents" ? copyText(preview?.text ?? "")
                                  : copyContents(previewCtx!.kind, previewCtx!.name);
  app.querySelectorAll<HTMLButtonElement>("[data-layout]").forEach((b) =>
    b.onclick = () => setPreviewLayout(b.dataset.layout as PreviewLayout));
  const closeBtn = document.querySelector<HTMLButtonElement>("#closePreviewBtn");
  if (closeBtn) closeBtn.onclick = () => closePreview();
  const backdrop = document.querySelector<HTMLElement>("#modalBackdrop");
  if (backdrop) backdrop.onclick = (e) => { if (e.target === backdrop) closePreview(); };
  const openAgents = document.querySelector<HTMLButtonElement>("#openAgentsBtn");
  if (openAgents) openAgents.onclick = () => showAgentsPreview();
  const saveBtn = document.querySelector<HTMLButtonElement>("#saveBtn");
  if (saveBtn && previewCtx) saveBtn.onclick = async () => {
    const text = editorValue() ?? preview?.text ?? document.querySelector<HTMLTextAreaElement>("#editor")!.value;
    if (saveBtn.disabled) return;
    saveBtn.disabled = true;
    const ctx = previewCtx!;
    try {
      if (invokeFn) {
        const saved = await invokeFn("save_file",
        { slug: current.slug, kind: ctx.kind, location: ctx.location, name: ctx.name, text, subdir: ctx.kind === "tab" ? fileSubdir : "" });
        if (previewCtx !== ctx) return;
        const latest = editorValue();
        preview = saved;
        if (latest !== null && latest !== text) previewDrafts.set(saved, latest);
      }
      else {
        demoText[ctx.name] = text;
        preview = { ...preview!, text };
      }
      previewMode = isMarkdownName(ctx.name) ? (previewMode === "source" ? "source" : "render") : "source";
      setToast(`Saved ${ctx.name} (backup written).`, "success");
    } catch (e) { setToast(String(e), "error"); }
    render();
  };
  const bellBtn = document.querySelector<HTMLButtonElement>("#bellBtn");
  if (bellBtn) bellBtn.onclick = () => { bellOpen = !bellOpen; render(); };
  const closeBell = document.querySelector<HTMLButtonElement>("#closeBellBtn");
  if (closeBell) closeBell.onclick = () => { bellOpen = false; render(); };
  app.querySelectorAll<HTMLButtonElement>("[data-dismiss-note]").forEach(button => {
    button.onclick = async () => {
      const id = button.dataset.dismissNote!;
      button.disabled = true;
      try {
        if (invokeFn) await invokeFn("notifications_dismiss", { id });
        notificationRevision++;
        notifications = notifications.filter(n => n.id !== id);
      } catch (e) { setToast(String(e), "error"); }
      render();
    };
  });
  const clearNotes = app.querySelector<HTMLButtonElement>("#clearNotesBtn");
  if (clearNotes) clearNotes.onclick = async () => {
    clearNotes.disabled = true;
    try {
      if (invokeFn) await invokeFn("notifications_clear");
      notificationRevision++;
      notifications = [];
    } catch (e) { setToast(String(e), "error"); }
    render();
  };
  const markRead = document.querySelector<HTMLButtonElement>("#markReadBtn");
  if (markRead) markRead.onclick = async () => {
    try { notifications = invokeFn ? await invokeFn("notifications_mark_read")
      : notifications.map((n) => ({ ...n, read: true })); }
    catch (e) { setToast(String(e), "error"); }
    render();
  };
  const addAction = app.querySelector<HTMLButtonElement>("#addAction");
  if (addAction) addAction.onclick = () => openJobForm("action");
  const addHousekeeping = app.querySelector<HTMLButtonElement>("#addHousekeeping");
  if (addHousekeeping) addHousekeeping.onclick = () => openJobForm("housekeeping");
  app.querySelectorAll<HTMLButtonElement>("[data-run-action]").forEach((b) => b.onclick = () => {
    const name = b.dataset.runAction!;
    if (b.dataset.confirm === "true" && !window.confirm(`Run ${name}?`)) return;
    startJob("run_action", name);
  });
  app.querySelectorAll<HTMLButtonElement>("[data-deploy-dry]").forEach((b) => b.onclick = () => {
    const name = b.dataset.deployDry!;
    dryRunDone[name] = false;
    startJob("deploy_dry_run", name, () => { dryRunDone[name] = true; });
  });
  app.querySelectorAll<HTMLButtonElement>("[data-deploy-run]").forEach((b) => b.onclick = () => {
    const name = b.dataset.deployRun!;
    if (!window.confirm(`Deploy ${name}?\nOnly files newer than remote (from dry-run plan) are sent.`)) return;
    dryRunDone[name] = false;
    startJob("deploy_run", name);
  });
  app.querySelectorAll<HTMLButtonElement>("[data-hk-run]").forEach((b) => b.onclick = () => {
    const name = b.dataset.hkRun!;
    if (b.dataset.confirm === "true" && !window.confirm(`Run housekeeping: ${name}?`)) return;
    runHousekeeping(name, false);
  });
  app.querySelectorAll<HTMLButtonElement>("[data-hk-undo]").forEach((b) => b.onclick = () =>
    runHousekeeping(b.dataset.hkUndo!, true));
  app.querySelectorAll<HTMLButtonElement>("[data-job-log]").forEach((b) => b.onclick = () => {
    const job = jobs.find((j) => j.id === b.dataset.jobLog);
    if (job) openLog(job);
  });
  const closeLog = document.querySelector<HTMLButtonElement>("#closeLogBtn");
  if (closeLog) closeLog.onclick = () => { logView = null; render(); };
  const list = app.querySelector<HTMLElement>(".snippetList");
  if (list) list.scrollTop = snippetScroll;
  const search = app.querySelector<HTMLInputElement>("#snipSearch");
  if (search) search.oninput = () => {
    snippetQuery = search.value;
    const pos = search.selectionStart ?? search.value.length;
    if (list) list.scrollTop = 0;
    render();
    const field = app.querySelector<HTMLInputElement>("#snipSearch")!;
    field.focus();
    field.setSelectionRange(pos, pos);
  };
  const filter = app.querySelector<HTMLSelectElement>("#snippetFilter");
  if (filter) filter.onchange = () => {
    snippetFilter = filter.value;
    if (list) list.scrollTop = 0;
    render();
  };
  app.querySelectorAll<HTMLButtonElement>("[data-snippet]").forEach(button => {
    button.onclick = () => {
      selectedSnippet = button.dataset.snippet!;
      button.focus();
      render();
      app.querySelector<HTMLButtonElement>(".snippetList [aria-pressed=true]")?.focus({ preventScroll: true });
    };
  });
  const active = availableSnippets().find(s => s.id === selectedSnippet);
  const copy = app.querySelector<HTMLButtonElement>("#snippetCopy");
  if (copy && active) copy.onclick = async () => {
    try {
      await writeClipboard(active.body);
      copiedId = active.id;
      copy.textContent = "Copied ✓";
      clearTimeout(copyTimer);
      copyTimer = window.setTimeout(() => {
        copiedId = "";
        const button = app.querySelector("#snippetCopy");
        if (button) button.textContent = "Copy";
      }, 1600);
    } catch {
      setToast("Copy failed. Select the snippet text and copy manually.", "error");
      render();
    }
  };
  const beginSnippet = (s?: Snippet) => {
    composing = true;
    editingSnippetId = s?.id ?? null;
    snipDraft = { title: s?.title ?? "", tags: s?.tags.join(", ") ?? "", body: s?.body ?? "", project: s?.project ?? current.slug };
    render();
    app.querySelector<HTMLInputElement>("#snipTitle")?.focus();
  };
  const add = app.querySelector<HTMLButtonElement>("#newSnippet");
  if (add) add.onclick = () => beginSnippet();
  const edit = app.querySelector<HTMLButtonElement>("#snippetEdit");
  if (edit && active) edit.onclick = () => beginSnippet(active);
  const del = app.querySelector<HTMLButtonElement>("#snippetDelete");
  if (del && active) del.onclick = async () => {
    if (!window.confirm(`Delete “${active.title}” from ${active.project || "all projects"}?`)) return;
    try {
      snippets = invokeFn ? await invokeFn("snippets_delete", { id: active.id }) : removeSnippet(snippets, active.id);
      setToast("Snippet deleted.", "success");
    } catch (e) { setToast(String(e), "error"); }
    render();
  };
  const scope = app.querySelector<HTMLSelectElement>("#snipScope");
  if (scope) scope.onchange = () => { snipDraft.project = scope.value; };
  const snipTitle = document.querySelector<HTMLInputElement>("#snipTitle");
  const snipTags = document.querySelector<HTMLInputElement>("#snipTags");
  const snipBody = document.querySelector<HTMLTextAreaElement>("#snipBody");
  if (snipTitle) snipTitle.oninput = () => { snipDraft.title = snipTitle.value; };
  if (snipTags) snipTags.oninput = () => { snipDraft.tags = snipTags.value; };
  if (snipBody) snipBody.oninput = () => { snipDraft.body = snipBody.value; };
  const cancelSnip = document.querySelector<HTMLButtonElement>("#snipCancel");
  if (cancelSnip) cancelSnip.onclick = () => {
    editingSnippetId = null; composing = false; render();
  };
  const save = document.querySelector<HTMLButtonElement>("#snipSave");
  if (save) save.onclick = async () => {
    const editingId = editingSnippetId;
    const project = snipDraft.project;
    const title = snipTitle!.value;
    const body = snipBody!.value;
    const tags = parseTags(snipTags!.value);
    try {
      if (!title.trim() || !body.trim()) throw "Snippet needs a title and body.";
      if (editingSnippetId) {
        const id = editingSnippetId;
        if (invokeFn) snippets = await invokeFn("snippets_update", { id, title, body, tags, project });
        else {
          const next = updateSnippet(snippets, id, { title, body, tags });
          if (!next) throw "Snippet no longer exists.";
          snippets = next.map(s => s.id === id ? { ...s, project } : s);
        }
        editingSnippetId = null;
        setToast("Snippet updated.", "success");
      } else if (invokeFn) {
        snippets = await invokeFn("snippets_save", { title, body, tags, project });
        setToast("Snippet saved.", "success");
      } else {
        snippets = [{ id: `s${Date.now()}`, title: title.trim(), body, tags, project }, ...snippets];
        setToast("Snippet saved.", "success");
      }
      selectedSnippet = editingId ?? snippets[0]?.id ?? "";
      composing = false;
      snippetQuery = "";
      if (snippetFilter !== "everything") snippetFilter = "all";
      if (list) list.scrollTop = 0;
    } catch (e) { setToast(String(e), "error"); }
    render();
  };
}

function tick() {
  const el = document.querySelector("#timer");
  if (!el) return;
  const s = Math.floor((Date.now() - started) / 1000);
  el.textContent = `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
}
document.addEventListener("keydown", (e) => {
  if (document.querySelector("dialog[open]")) return;
  if (shouldClosePreview(e.key, !!preview)) { e.preventDefault(); closePreview(); return; }
  if (e.key === "Escape") {
    if (ctxMenu) { ctxMenu = null; render(); }
    else if (bellOpen) { bellOpen = false; render(); }
    return;
  }
  const ae = document.activeElement as HTMLElement | null;
  const typing = !!ae && (ae.tagName === "INPUT" || ae.tagName === "TEXTAREA" ||
    ae.tagName === "SELECT" || ae.isContentEditable);
  if (ae?.isContentEditable) return;
  if (ae?.id === "editor" && (e.ctrlKey || e.metaKey)) return; // leave editor combos alone
  const a = shortcutFor({ key: e.key, ctrlKey: e.ctrlKey, metaKey: e.metaKey, altKey: e.altKey, typing });
  if (!a) return;
  e.preventDefault();
  switch (a.type) {
    case "tab": openTab(a.tab); break;
    case "settings": openTab("settings"); break;
    case "focus-capture": document.querySelector<HTMLInputElement>("#capture")?.focus(); break;
    case "refresh": refresh(); break;
    case "done": if (state.next && !state.readonly_browse)
      act("checklist_done", { slug: current.slug, milestone: viewing }, () => applyDone(demoMd)); break;
    case "skip": if (state.next && !state.readonly_browse)
      act("checklist_skip", { slug: current.slug, milestone: viewing }, () => applySkip(demoMd)); break;
  }
});
document.addEventListener("click", (e) => {
  if (ctxMenu && !(e.target as HTMLElement).closest(".ctxMenu")) { ctxMenu = null; render(); }
});
applySettings();
render();
setInterval(tick, 1000);
setInterval(pollJobsNotifications, 15000);
init();
