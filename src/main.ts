import { reviewChecklist } from "./checklistSetup";
import { savedBrief } from "./handoff";
import { draftId, readLocal, writeLocal, projectKey, type ReadingPlace } from "./lib/resume";
import { setSnippetSource, highlightMarkdown, markdownEditor, bindMarkdownEditor } from "./lib/markdownEditor";
import { newWorkspace } from "./workspace";
import { installDrops, newHandoff, receiveFiles } from "./handoff";
import "./style.css";
import { parseChecklist, applyDone, applySkip, applyCapture } from "./lib/checklist";
import { searchSnippets, parseTags, removeSnippet, updateSnippet, type Snippet } from "./lib/snippets";
import { isSharedFolder, SHARED_FOLDERS, sharedMoveTargets, moveLabel, formatSize, stripTxtMarker, tabMoveTargets, isTextName, isImageName, joinSubdir, parentSubdir, type SharedFolder } from "./lib/files";
import { renderMarkdown, isMarkdownName } from "./lib/markdown";
import { parsePreviewLayout, shouldClosePreview, hasUnsavedEdits, PREVIEW_LAYOUT_KEY, type PreviewLayout } from "./lib/preview";
import { deployReady, unreadCount, nowText, finishedToast, runningJobs } from "./lib/actions";
import { APP_VERSION, SETTINGS_KEY, parseSettings, toastAutoDismissMs, shortcutFor, SHORTCUT_HELP, emptyState, loadingLabel, type Settings, type Toast, type ToastKind } from "./lib/polish";

interface ProjectInfo { slug: string; name: string; ok: boolean; warnings: string[]; errors: string[] }
interface Item { text: string; done: boolean; section?:string; group?:number; depth?:number }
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
  readonly_browse: boolean; revision?:string; source_label: string; items: Item[];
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

setSnippetSource(()=>snippets.filter(s=>!s.project || s.project===current.slug));
function savedIds(group:string):string[] {
  return readLocal<string[]>(projectKey(current.slug,group)) ?? [];
}
function toggleId(group:string,id:string) {
  const saved=savedIds(group);
  writeLocal(projectKey(current.slug,group),saved.includes(id)?saved.filter(x=>x!==id):[id,...saved]);
}
async function copyFromList(s:Snippet,button:HTMLButtonElement) {
  const slug=current.slug;
  try {
    await writeClipboard(s.body);
    if(current.slug!==slug)return;
    writeLocal(projectKey(slug,"copiedSnippets"),[s.id,...savedIds("copiedSnippets").filter(id=>id!==s.id)].slice(0,10));
    button.textContent="Copied ✓";
    window.setTimeout(()=>{if(button.isConnected)button.textContent="Copy";},1600);
  } catch {setToast("Copy failed. Select the text and copy manually.","error");render();}
}
function bindSnippetLists() {
  app.querySelectorAll<HTMLButtonElement>("[data-star]").forEach(b=>b.onclick=()=>{
    const id=b.dataset.star!;
    toggleId("favourites",id);
    render();
    const stars=Array.from(app.querySelectorAll<HTMLButtonElement>("[data-star]"));
    (stars.find(x=>x.dataset.star===id) ?? stars[0] ?? app.querySelector<HTMLButtonElement>("[data-collection]"))?.focus();
  });
  app.querySelectorAll<HTMLButtonElement>("[data-collection]").forEach(b=>b.onclick=()=>{
    writeLocal(projectKey(current.slug,"collection"),b.dataset.collection);
    snippetScroll=0;
    const list=app.querySelector(".snippetList");
    if(list)list.scrollTop=0;
    render();
    app.querySelector<HTMLButtonElement>("[data-collection][aria-pressed=true]")?.focus();
  });
  app.querySelectorAll<HTMLButtonElement>("[data-direct-copy]").forEach(b=>b.onclick=()=>{
    const s=snippets.find(x=>x.id===b.dataset.directCopy);
    if(s)void copyFromList(s,b);
  });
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
  const favourites=savedIds("favourites");
  const recent=savedIds("copiedSnippets");
  const collection=readLocal<string>(projectKey(current.slug,"collection")) ?? "All";
  const shown = searchSnippets(availableSnippets().filter(s =>
    snippetFilter === "everything" || snippetFilter === "all" || (snippetFilter === "global" ? !s.project : !!s.project)), snippetQuery)
    .filter(s=>collection==="Favourites"?favourites.includes(s.id):collection==="Recent"?recent.includes(s.id):true);
  if(collection==="Recent") shown.sort((a,b)=>recent.indexOf(a.id)-recent.indexOf(b.id));
  const active = shown.find(s => s.id === selectedSnippet) ?? shown[0];
  selectedSnippet = active?.id ?? "";
  const meta = (s: Snippet) => `<span class="snippetMeta">${esc(s.project || "Global")} &nbsp; ${s.tags.map(tag => "#" + esc(tag)).join(" &nbsp; ")}</span>`;
  return `<div class="snippetTools">
    <input type="search" id="snipSearch" aria-label="Search snippets" placeholder="Search snippets" value="${esc(snippetQuery)}" />
    <select id="snippetFilter" aria-label="Filter snippets">
      ${[["everything","All projects"],["all","Project + global"],["project",current.name],["global","Global only"]].map(([key,label]) =>
        `<option value="${key}" ${snippetFilter === key ? "selected" : ""}>${esc(label)}</option>`).join("")}
    </select>
    ${["All","Favourites","Recent"].map(label=>`<button data-collection="${label}" aria-pressed="${collection===label}" ${composing?"disabled":""}>${label}</button>`).join("")}
    <button id="newSnippet" ${composing ? "disabled" : ""}>+ New snippet</button>
  </div>
  <div class="snippetSpace">
    <ul class="rows snippetList">${shown.map(s => `<li><button data-snippet="${esc(s.id)}" aria-pressed="${active === s}" ${composing ? "disabled" : ""}>
      <strong>${esc(s.title)}</strong>${meta(s)}</button><button data-star="${esc(s.id)}" aria-pressed="${favourites.includes(s.id)}" aria-label="Favourite ${esc(s.title)}" ${composing?"disabled":""}>${favourites.includes(s.id)?"★":"☆"}</button><button data-direct-copy="${esc(s.id)}" aria-label="Copy ${esc(s.title)}">Copy</button></li>`).join("") || `<li class="emptyState">${esc(emptyState(snippetQuery || snippetFilter !== "all" ? "snippets-search" : "snippets"))}</li>`}</ul>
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
  if (ms !== null) toastTimer = setTimeout(() => {
    toast = null; lastUndo = null; app.querySelector(".toast")?.remove();
  }, ms);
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
function localEditKey() {
  return previewCtx && previewCtx.kind !== "agents"
    ? draftId(current.slug, previewCtx.kind, previewCtx.location, previewCtx.kind === "tab" ? fileSubdir : "", previewCtx.name) : "";
}
let unsavedLocally = false;
function dirtyPreview() { return !!preview && hasUnsavedEdits("edit", editorValue(), preview.text); }
function allowPreviewChange() {
  if (!dirtyPreview()) return true;
  if (unsavedLocally) return window.confirm("Draft storage failed. Discard unsaved changes?");
  return true;
}
function recoverEditor() {
  const key = localEditKey();
  const saved = key ? readLocal<{ saved: string; draft: string }>(key) : null;
  if (!preview?.editable || !saved || typeof saved.draft !== "string" || saved.draft === preview.text) return;
  if (saved.saved !== preview.text) {
    const dialog = document.createElement("dialog");
    dialog.className = "handoff";
    dialog.innerHTML = `<form method="dialog"><h2>File changed since your draft</h2>
      <p>Compare this draft with the current file before saving.</p>
      <label>Saved file<textarea readonly rows="4"></textarea></label>
      <label>Local draft<textarea readonly rows="5"></textarea></label>
      <div class="handoffFoot"><button value="keep" autofocus>Keep file and draft</button><button value="restore">Edit draft</button></div></form>`;
    const fields = dialog.querySelectorAll("textarea");
    fields[0].value = preview.text; fields[1].value = saved.draft;
    const doc = preview;
    document.body.append(dialog);
    dialog.onclose = () => {
      dialog.remove();
      if (dialog.returnValue === "restore" && preview === doc) {
        previewDrafts.set(doc, saved.draft);
        previewMode = "edit";
        render();
      }
    };
    dialog.showModal();
    return;
  }
  previewDrafts.set(preview, saved.draft);
  if (previewCtx && !isMarkdownName(previewCtx.name)) previewMode = "edit";
}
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
type ReplyLink = [SharedFolder, string];
type MailSummary = { incoming: number; replies: Record<string, ReplyLink[]> };
let mail: MailSummary = { incoming: 0, replies: {} };
let mailVersion = 0;
const incomingFolder = () => sharedFolder === "incoming" || sharedFolder === "incoming/read";
function linksFor(name: string): ReplyLink[] {
  return Object.hasOwn(mail.replies, name) ? mail.replies[name] : [];
}
function folderBadge(folder: SharedFolder) {
  return folder === "incoming" && mail.incoming ? `<span class="badge">${mail.incoming}</span>` : "";
}
async function syncMail() {
  if (!invokeFn || !current.ok) return;
  const slug = current.slug;
  const version = ++mailVersion;
  try {
    const summary = await invokeFn("mail_summary", { slug }) as MailSummary;
    if (current.slug !== slug || version !== mailVersion) return;
    mail = summary;
    const tab = app.querySelector("[data-uitab=shared]");
    const folder = app.querySelector("[data-shared=incoming]");
    for (const node of [tab, folder]) {
      if (!node) continue;
      if (node.querySelector(".badge")?.textContent === (mail.incoming ? String(mail.incoming) : "")) continue;
      node.querySelector(".badge")?.remove();
      if (mail.incoming) node.insertAdjacentHTML("beforeend", folderBadge("incoming"));
    }
    if (uiTab === "shared" && incomingFolder()) {
      app.querySelectorAll<HTMLElement>("[data-mail-state]").forEach(el =>
        { const label = mailLabel(el.dataset.mailState!); if (el.textContent !== label) el.textContent = label; });
    }
  } catch { /* A missing mailbox stays usable via its existing error UI. */ }
}
function mailLabel(name: string) {
  const labels: string[] = [];
  if (savedBrief(current.slug, name)) labels.push("Draft");
  if (linksFor(name).length) labels.push("Replied");
  return labels.join(" · ");
}
function replyControls() {
  if (!previewCtx || previewCtx.kind !== "shared" || !incomingFolder() || previewCtx.location !== sharedFolder) return "";
  const links = linksFor(previewCtx.name);
  return `<button class="mini on" id="replyBrief">${savedBrief(current.slug, previewCtx.name) ? "Resume draft" : "Reply"}</button>
    ${links.length ? `<div class="replyLinks"><span>Replied</span>${links.map(([folder, file]) =>
      `<button class="mini" data-reply-folder="${esc(folder)}" data-reply-file="${esc(file)}">Open reply · ${esc(file)}</button>`).join("")}</div>` : ""}`;
}

async function afterHandoff(slug: string, filename: string, original?: string) {
  if (current.slug !== slug) return;
  await syncMail();
  if (current.slug !== slug) return;
  setToast("Created in Outgoing: " + filename, "success");
  render();
  if (!original || sharedFolder !== "incoming" || uiTab !== "shared") return;
  const dialog = document.createElement("dialog");
  dialog.className = "handoff";
  dialog.innerHTML = `<form method="dialog"><h2>Reply created in Outgoing</h2>
    <p>${esc(filename)}</p><p>Mark <strong>${esc(original)}</strong> as read?</p>
    <div class="handoffFoot"><button value="keep" autofocus>Leave in Incoming</button>
    <button value="read">Mark as read</button></div></form>`;
  document.body.append(dialog);
  dialog.onclose = async () => {
    const move = dialog.returnValue === "read";
    dialog.remove();
    if (current.slug !== slug || uiTab !== "shared" || sharedFolder !== "incoming") return;
    if (move && previewCtx?.name === original) await moveShared(original, "incoming/read", false);
    app.querySelector<HTMLButtonElement>("#replyBrief")?.focus({ preventScroll: true });
  };
  dialog.showModal();
}

function wireReplies() {
  const reply = app.querySelector<HTMLButtonElement>("#replyBrief");
  if (reply && previewCtx && preview) reply.onclick = () => {
    if (!preview || !previewCtx) return;
    const name = previewCtx.name;
    newHandoff(outgoingWorkspace(), { name, text: editorValue() ?? preview.text, image: preview.image,
      note: preview.note, markdown: isMarkdownName(name) });
  };
  app.querySelectorAll<HTMLButtonElement>("[data-reply-file]").forEach(button => {
    button.onclick = async () => {
      if (!allowPreviewChange()) return;
      const folder = button.dataset.replyFolder as SharedFolder;
      const name = button.dataset.replyFile!;
      const slug = current.slug;
      sharedFolder = folder;
      await loadShared();
      if (current.slug === slug && sharedFolder === folder && uiTab === "shared") await showPreview("shared", name);
    };
  });
}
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

let readingProject = "";
let restoring = false;

let workspaceEpoch = 0;


function rememberPlace() {
  if (restoring || readingProject !== current.slug || loading || !invokeFn) return;
  const scroll = (selector: string) => app.querySelector<HTMLElement>(selector)?.scrollTop ?? 0;
  const selected = previewCtx && previewCtx.kind !== "agents" ? previewCtx.name : "";
  const scrollBody = app.querySelector<HTMLElement>(".previewPane .md,.modalCard .md,.previewPane pre:not(.syntaxMd),.modalCard pre:not(.syntaxMd),#editor:not([hidden])");
  const place: ReadingPlace = {
    tab: uiTab, fileTab, subdir: fileSubdir, folder: sharedFolder,
    selected, listTop: scroll(".mailRows,.fileBrowser .splitList"),
    previewTop: scroll(".previewPane,.modalCard"),
    contentTop: scrollBody?.scrollTop ?? 0,
    mode: previewMode,
    pageTop: document.scrollingElement?.scrollTop ?? 0, panelTop: scroll(".panel"),
    milestone: viewing
  };
  writeLocal(projectKey(current.slug, "place"), place);
  writeLocal(projectKey(current.slug, "place/"+uiTab), place);
  if (uiTab === "snippets") {
    writeLocal(projectKey(current.slug, "snippetQuery"), snippetQuery);
    writeLocal(projectKey(current.slug, "snippetScope"), snippetFilter);
    writeLocal(projectKey(current.slug, "snippetId"), selectedSnippet);
    writeLocal(projectKey(current.slug, "snippetScroll"), scroll(".snippetList"));
  }
}
function watchReadingPlace() {
  readingProject = current.slug;
  rememberPlace();
}
async function restoreTab(place: ReadingPlace, tab: UiTab, turn: number) {
      if (isSharedFolder(place.folder)) sharedFolder = place.folder;
      if (state.tabs.some(t => t.exists && t.name === place.fileTab)) {
        fileTab = place.fileTab;
        if (typeof place.subdir === "string") fileSubdir = place.subdir;
      }
      await displayTab(tab);
      if (turn !== workspaceEpoch || (uiTab as UiTab) !== tab) return;
      if (tab === "files" && fileSubdir && listNote) { fileSubdir = ""; await loadTabFiles(); }
      if (turn !== workspaceEpoch || (uiTab as UiTab) !== tab) return;
      const list = tab === "files" ? tabFiles : sharedFiles;
      if ((tab === "files" || tab === "shared") && list.some(f => f.name === place.selected && !f.is_dir)) {
        if (tab === "files") paneHidden = false;
        await showPreview(tab === "files" ? "tab" : "shared", place.selected);
        if (turn !== workspaceEpoch || (uiTab as UiTab) !== tab) return;
        if (preview && place.mode === "source" && isMarkdownName(place.selected)) {
          previewMode = "source"; render();
        }
      }
      if (turn !== workspaceEpoch || (uiTab as UiTab) !== tab) return;
      const restore = (selector: string, top: number) => {
        const item = app.querySelector<HTMLElement>(selector);
        if (item && Number.isFinite(top)) item.scrollTop = top;
      };
      restore(".mailRows,.fileBrowser .splitList", place.listTop);
      restore(".previewPane,.modalCard", place.previewTop);
      restore(".previewPane .md,.modalCard .md,.previewPane pre:not(.syntaxMd),.modalCard pre:not(.syntaxMd),#editor:not([hidden])", place.contentTop);
      restore(".panel", place.panelTop);
      if (Number.isFinite(place.pageTop)) window.scrollTo(0, place.pageTop);

}

function preference(name:string) { return readLocal<boolean>(projectKey(current.slug,name)) === true; }
function compactNext(task:string) {
  return `<details><summary>${esc(task.slice(0,74))}${task.length>74?"…":""}</summary>${esc(task)}</details>`;
}
const pendingCaptures=new Set<string>();
function captureEditor(kind:"note"|"snippet",text:string,saved:()=>void) {
  const slug=current.slug;
  const note=kind==="note";
  const key=projectKey(slug,"capture-editor/"+kind);
  const previous=readLocal<{seed:string;title:string;body:string;tags:string}>(key);
  const recovered=previous?.seed===text?previous:null;
  const dialog=document.createElement("dialog");
  dialog.className="handoff jobForm captureEditor";
  dialog.setAttribute("aria-labelledby","captureHeading");
  dialog.innerHTML=`<form><h2 id="captureHeading">${note?"New note":"New snippet"}</h2>
    <span class="muted">${esc(current.name)} · ${note?"drafts/ · Markdown":"Project snippet"}</span>
    <label>Title<input name="title" required autofocus /></label>
    ${note?"":'<label>Tags (comma separated)<input name="tags"></label>'}
    <label>${note?"Markdown":"Snippet body"}<textarea name="body" required rows="9"></textarea></label>
    <output role="alert"></output>
    <div class="handoffFoot"><button type="button">Cancel</button>
    <button type="submit" class="mini on">${note?"Save note":"Save snippet"}</button></div></form>`;
  document.body.append(dialog);
  const form=dialog.querySelector("form")!;
  const title=form.querySelector("input")!;
  const body=form.querySelector("textarea")!;
  const tags=form.querySelector<HTMLInputElement>("[name=tags]");
  const output=form.querySelector("output")!;
  const cancel=form.querySelector("button")!;
  const submit=form.querySelector<HTMLButtonElement>("[type=submit]")!;
  title.value=recovered?.title ?? "";
  body.value=recovered?.body ?? text;
  if(tags)tags.value=recovered?.tags ?? "";
  form.oninput=()=>{
    output.textContent=writeLocal(key,{seed:text,title:title.value,body:body.value,tags:tags?.value??""})
      ? "" : "Draft storage full. Copy your edits before closing.";
  };
  cancel.onclick=()=>dialog.close();
  dialog.oncancel=e=>{if(submit.disabled)e.preventDefault();};
  dialog.onclose=()=>dialog.remove();
  form.onsubmit=async e=>{
    e.preventDefault();
    if(submit.disabled || current.slug!==slug)return;
    if(!title.value.trim() || !body.value.trim()){output.textContent="Enter a title and body.";return;}
    if(!invokeFn){output.textContent="Open AIDE desktop to save.";return;}
    const invoke=invokeFn;
    const fields={title:title.value.trim(),body:body.value};
    const controls=form.querySelectorAll<HTMLInputElement|HTMLTextAreaElement|HTMLButtonElement>("input,textarea,button");
    controls.forEach(c=>c.disabled=true);
    try {
      let message="Project snippet saved.";
      if(note){
        const filename=await invoke("capture_note",{slug,...fields});
        message="Saved drafts/"+filename;
      } else {
        const updated=await invoke("snippets_save",{...fields,tags:parseTags(tags!.value),project:slug});
        if(current.slug===slug) snippets=updated;
      }
      writeLocal(key,null);
      saved();
      dialog.close();
      if(current.slug===slug){setToast(message,"success");render();}
    } catch(error){
      controls.forEach(c=>c.disabled=false);
      output.textContent=String(error);
      submit.focus();
    }
  };
  dialog.showModal();
}

function openCapture() {
  app.querySelector(".pinned")?.classList.add("showCapture");
  app.querySelector<HTMLInputElement>("#capture")?.focus();
}
let noteVisible=false;
async function resumeWorkspace() {
  noteVisible=!!readLocal<string>(projectKey(current.slug,"leftOff"));
  const slug = current.slug;
  const turn = ++workspaceEpoch;
  restoring = true;
  readingProject = "";
  notificationRevision++;
  mail = { incoming: 0, replies: {} };
  viewing = null;
  folderQuery=""; mailFilter="All";
  fileTab = ""; fileSubdir = ""; sharedFolder = "incoming";
  preview = null; previewCtx = null; lastUndo = null;
  jobs = []; notifications = []; dryRunDone = {}; logView = null;
  uiTab = "checklist";
  const place = readLocal<ReadingPlace>(projectKey(slug, "place"));
  snippetQuery = readLocal<string>(projectKey(slug, "snippetQuery")) ?? "";
  snippetProject = slug;
  selectedSnippet = readLocal<string>(projectKey(slug, "snippetId")) ?? "";
  snippetScroll = readLocal<number>(projectKey(slug, "snippetScroll")) ?? 0;
  snippetFilter = "all";
  const scope=readLocal<string>(projectKey(slug,"snippetScope"));
  if(scope && ["everything","all","project","global"].includes(scope)) snippetFilter=scope;
  try {
    await refresh();
    if (turn !== workspaceEpoch || current.slug !== slug || state.slug !== slug) return;
    if (place && ["checklist","files","shared","snippets","settings","actions"].includes(place.tab)) {
      const tab = place.tab as UiTab;
      if (typeof place.milestone === "number" && (place.milestone===todoView || state.milestones.some(m => m.n === place.milestone))) {
        viewing = place.milestone;
        await refresh();
      }
      if (turn !== workspaceEpoch) return;
      await restoreTab(place, tab, turn);
    }
    void syncMail();
  } finally {
    if (turn === workspaceEpoch) { restoring = false; watchReadingPlace(); }
  }
}
window.addEventListener("pagehide", rememberPlace);
document.addEventListener("visibilitychange", () => { if (document.hidden) rememberPlace(); });
let scrollTimer = 0;
window.addEventListener("scroll", () => {
  if (restoring) return;
  clearTimeout(scrollTimer);
  scrollTimer = window.setTimeout(rememberPlace, 240);
}, true);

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
    await resumeWorkspace();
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
      const slug = current.slug;
      const fresh = await invokeFn("get_project_state", { slug, milestone: viewing });
      if (current.slug !== slug) return;
      state = fresh;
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
    await syncMail();
  } catch (e) { if (request === sharedRequest) listNote = String(e); }
  if (request === sharedRequest) { loading = ""; render(); }
}
async function openTab(tab: UiTab) {
  if (!allowPreviewChange()) return;
  if (tab === uiTab && !restoring) return;
  rememberPlace();
  const saved = readLocal<ReadingPlace>(projectKey(current.slug,"place/"+tab));
  const turn = ++workspaceEpoch;
  restoring = true;
  try {
    if (saved && saved.tab===tab) await restoreTab(saved,tab,turn);
    else await displayTab(tab);
  } finally {
    if(turn===workspaceEpoch) { restoring=false; watchReadingPlace(); }
  }
}
async function displayTab(tab: UiTab) {
  folderQuery=""; mailFilter="All";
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

function finishTask(skip:boolean, args:Record<string,unknown>, demo:()=>string|null) {
  if (!invokeFn) return act(skip ? "checklist_skip" : "checklist_done", args, demo);
  const index=state.items.findIndex(item=>!item.done);
  if(index>=0) return changeTask(skip?"skip":"toggle",index);
}

async function act(cmd: string, args: Record<string, unknown>, demo: () => string | null) {
  try {
    if (invokeFn) {
      const updated = await invokeFn(cmd, args);
      if (cmd === "quick_capture" && typeof args.slug === "string") {
        const key = projectKey(args.slug, "capture");
        if (readLocal<string>(key) === args.text) writeLocal(key, null);
      }
      if (args.slug !== current.slug) return;
      state = updated;
    }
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
    if (unsavedLocally && dirtyPreview()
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
    if (kind==="tab" && !restoring) recordDocument(documentRef(kind,name),"Recent");
    preview = result;
    unsavedLocally = false;
    recoverEditor();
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

  if (confirmUnsaved && unsavedLocally && dirtyPreview()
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
  if (preview && dirtyPreview() && previewCtx?.name === name) {
    setToast("Save or discard the draft before moving this file.", "error"); render(); return;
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
      void syncMail();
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

type DocumentRef = { slug:string; kind:"tab"|"shared"; folder:string; subdir:string; name:string };
const todoView = 4294967295;
let folderQuery = "";
let mailFilter = "All";
function documentRef(kind:DocumentRef["kind"], name:string):DocumentRef {
  return {slug:current.slug,kind,folder:kind==="tab"?fileTab:sharedFolder,subdir:kind==="tab"?fileSubdir:"",name};
}
function bookmarks(group:string) {
  return readLocal<DocumentRef[]>(projectKey(current.slug,group)) ?? [];
}
function sameDocument(a:DocumentRef,b:DocumentRef) {
  return a.slug===b.slug && a.folder===b.folder && a.subdir===b.subdir && a.name===b.name && a.kind===b.kind;
}
function recordDocument(doc:DocumentRef,group:string) {
  const entries=bookmarks(group);
  const rest=entries.filter(d=>!sameDocument(d,doc));
  if(group==="Recent" || entries.length===rest.length) rest.unshift(doc);
  writeLocal(projectKey(doc.slug,group),group==="Recent"?rest.slice(0,10):rest);
}
function fileTools() {
  const parts=fileSubdir.split("/").filter(Boolean);
  return `<div class="chips docTools">
    ${[fileTab,...parts].map((part,i)=>`<button class="chip" data-crumb="${i}">${esc(part)}</button>`).join(" / ")}
    <input id="folderQuery" type="search" placeholder="Search this folder" aria-label="Search this folder" value="${esc(folderQuery)}">
    ${["Pinned","Recent"].map(group=>`<button data-shelf="${group}">${group} (${bookmarks(group).length})</button>`).join("")}
    </div>`;
}
function filteredFiles() {
  return tabFiles.filter(f=>f.name.toLowerCase().includes(folderQuery.toLowerCase()));
}
function sharedRows() {
  const entries=sharedFiles.filter(f=>{
    if(mailFilter==="Drafts") return incomingFolder() && !!savedBrief(current.slug,f.name);
    if(mailFilter==="Replied") return incomingFolder() && linksFor(f.name).length>0;
    if(mailFilter==="Unread") return sharedFolder==="incoming" && !f.is_dir;
    return true;
  });
  const draft=mailFilter==="Drafts" && sharedFolder==="outgoing" && savedBrief(current.slug);
  if (draft) return '<button data-compose-draft>Resume outgoing draft</button>';
  if (!entries.length && mailFilter!=="All") return '<p role="status">No matches in this folder.</p>';
  return fileRows(entries,"shared");
}
function threadButtons(name:string) {
  if(incomingFolder()) return linksFor(name).map(([folder,file])=>
    `<button class="mini" data-thread="${esc(folder)}" data-message="${esc(file)}">↳ ${esc(file)}</button>`).join("");
  return Object.entries(mail.replies).filter(([,links])=>links.some(([folder,file])=>folder===sharedFolder && file===name))
    .map(([original])=>`<button class="mini" data-original="${esc(original)}">Original · ${esc(original)}</button>`).join("");
}
function documentActions(kind:DocumentRef["kind"],name:string) {
  const pinned=kind==="tab" && bookmarks("Pinned").some(d=>sameDocument(d,documentRef(kind,name)));
  return `<div class="docActions">
    ${kind==="tab"?`<button class="mini" data-pin-doc="${esc(name)}" aria-pressed="${pinned}" aria-label="${pinned?"Unpin":"Pin"} ${esc(name)}">${pinned?"Unpin":"Pin"}</button>`:threadButtons(name)}
    <button class="mini" data-add-doc="${esc(name)}" aria-label="Create task from ${esc(name)}">+ Task</button></div>`;
}
function taskTitle(text:string) { return text.replace(/ \[Open document\]\(aide-doc:[^)]+\)$/, ""); }
function linkedTask(text:string) {
  const match=text.match(/^(.*) \[Open document\]\(aide-doc:([^)]*)\)$/);
  if(!match) return "";
  return `<button class="mini" data-document="${esc(match[2])}">Open document</button>`;
}
function documentToken(doc:DocumentRef) {
  return encodeURIComponent(JSON.stringify(doc)).replace(/\(/g,"%28").replace(/\)/g,"%29");
}
async function openDocument(doc:DocumentRef) {
  if(!allowPreviewChange()) return;
  const slug=current.slug;
  try {
    if(doc.slug!==slug || typeof doc.name!=="string" || typeof doc.subdir!=="string") throw Error("Document belongs to another project or link is invalid.");
    const files=doc.kind==="tab";
    if(files ? !state.tabs.some(t=>t.name===doc.folder && t.exists) : doc.kind!=="shared" || !isSharedFolder(doc.folder))
      throw Error("The linked folder is unavailable.");
    const sourceTab=uiTab;
    const entries:FileEntry[]=invokeFn ? await invokeFn(files?"list_tab_files":"list_shared",files?
      {slug,tab:doc.folder,subdir:doc.subdir}:{slug,folder:doc.folder}) : [];
    if(slug!==current.slug) return;
    if(uiTab!==sourceTab)return;
    if(!entries.some(f=>!f.is_dir && f.name===doc.name)) throw Error("File moved or missing: "+doc.name);
    rememberPlace();
    folderQuery=""; mailFilter="All";
    if(files) { fileTab=doc.folder; fileSubdir=doc.subdir; paneHidden=false; }
    else if(isSharedFolder(doc.folder)) sharedFolder=doc.folder;
    const tab:UiTab=files?"files":"shared";
    await displayTab(tab);
    if(current.slug===slug && (uiTab as UiTab)===tab && (files?fileTab===doc.folder && fileSubdir===doc.subdir:sharedFolder===doc.folder))
      await showPreview(doc.kind,doc.name);
  } catch(error) {
    if(current.slug===slug){setToast(String(error)+" The task is preserved.","error");render();}
  }
}
async function openOriginal(name:string) {
  const slug=current.slug;
  if(!invokeFn || !allowPreviewChange()) return;
  try {
    const matches:DocumentRef[]=[];
    for(const folder of SHARED_FOLDERS.filter(f=>!f.startsWith("outgoing"))) {
      const entries:FileEntry[]=await invokeFn("list_shared",{slug,folder});
      if(slug!==current.slug)return;
      if(entries.some(f=>!f.is_dir && f.name===name)) matches.push({slug,kind:"shared",folder,subdir:"",name});
    }
    if(matches.length===1) await openDocument(matches[0]);
    else if(matches.length) documentShelf("Choose original",matches);
    else {setToast("Original unavailable: "+name,"error");render();}
  } catch(error){if(current.slug===slug){setToast(String(error),"error");render();}}
}
function bindDocuments() {
  const query=app.querySelector<HTMLInputElement>("#folderQuery");
  if(query) query.oninput=()=>{
    folderQuery=query.value;
    const pos=query.selectionStart;
    render();
    const next=app.querySelector<HTMLInputElement>("#folderQuery");
    next?.focus({preventScroll:true});
    next?.setSelectionRange(pos,pos);
  };
  app.querySelectorAll<HTMLButtonElement>("[data-crumb]").forEach(b=>b.onclick=()=>{
    if(!allowPreviewChange())return;
    fileSubdir=fileSubdir.split("/").slice(0,Number(b.dataset.crumb)).join("/");
    folderQuery=""; void loadTabFiles();
  });
  app.querySelectorAll<HTMLButtonElement>("[data-shelf]").forEach(b=>b.onclick=()=>documentShelf(b.dataset.shelf!));
  app.querySelectorAll<HTMLButtonElement>("[data-pin-doc]").forEach(b=>b.onclick=()=>{
    recordDocument(documentRef("tab",b.dataset.pinDoc!),"Pinned");
    render();
    Array.from(app.querySelectorAll<HTMLButtonElement>("[data-pin-doc]")).find(x=>x.dataset.pinDoc===b.dataset.pinDoc)?.focus();
  });
  app.querySelectorAll<HTMLButtonElement>("[data-add-doc]").forEach(b=>b.onclick=()=>{
    captureDocument(documentRef(uiTab==="files"?"tab":"shared",b.dataset.addDoc!));
  });
  app.querySelectorAll<HTMLButtonElement>("[data-mail-filter]").forEach(b=>b.onclick=()=>{
    mailFilter=b.dataset.mailFilter!;
    render();
    app.querySelector<HTMLButtonElement>('[data-mail-filter][aria-pressed="true"]')?.focus();
  });
  app.querySelectorAll<HTMLButtonElement>("[data-thread]").forEach(b=>b.onclick=()=>{
    void openDocument({...documentRef("shared",b.dataset.message!),folder:b.dataset.thread!});
  });
  app.querySelectorAll<HTMLButtonElement>("[data-original]").forEach(b=>b.onclick=()=>void openOriginal(b.dataset.original!));
  const compose=app.querySelector<HTMLButtonElement>("[data-compose-draft]");
  if(compose) compose.onclick=()=>newHandoff(outgoingWorkspace());
  const tasks=app.querySelector<HTMLElement>(".taskList");
  tasks?.addEventListener("click",event=>{
    const button=(event.target as HTMLElement).closest<HTMLButtonElement>("[data-document]");
    if(!button)return;
    try {void openDocument(JSON.parse(decodeURIComponent(button.dataset.document!)));}
    catch {setToast("Invalid document link. Task preserved.","error");render();}
  });
}

function documentShelf(group:string,docs=bookmarks(group)) {
  const dialog=document.createElement("dialog");
  dialog.className="taskMenu";
  const canRemove=group==="Pinned" || group==="Recent";
  dialog.innerHTML=`<h2>${group}</h2><ul class="rows">${docs.map((doc,i)=>`<li><button class="linkBtn" data-saved-doc="${i}">${esc([doc.folder,doc.subdir,doc.name].filter(Boolean).join(" / "))}</button>
    ${canRemove?`<button class="mini" data-forget="${i}">Remove</button>`:""}</li>`).join("") || "<li>No files yet</li>"}</ul><button>Close</button>`;
  app.append(dialog);
  dialog.onclose=()=>dialog.remove();
  dialog.onclick=e=>{
    const b=(e.target as HTMLElement).closest("button");
    if(!b)return;
    dialog.close();
    if(b.dataset.savedDoc) void openDocument(docs[Number(b.dataset.savedDoc)]);
    if(b.dataset.forget){
      docs.splice(Number(b.dataset.forget),1);
      writeLocal(projectKey(current.slug,group),docs);
      render();
    }
  };
  dialog.showModal();
}
function captureDocument(doc:DocumentRef) {
  const dialog=document.createElement("dialog");
  dialog.className="taskMenu";
  dialog.innerHTML=`<form><label>Task in project checklist<input required value="Review ${esc(doc.name)}"></label>
    <p>${esc(doc.name)}</p><button type="submit">Create task</button> <button type="button">Cancel</button><output role="alert"></output></form>`;
  app.append(dialog);
  dialog.onclose=()=>dialog.remove();
  dialog.querySelector<HTMLButtonElement>('[type="button"]')!.onclick=()=>dialog.close();
  dialog.querySelector("form")!.onsubmit=async event=>{
    event.preventDefault();
    const title=dialog.querySelector("input")!.value.trim();
    if(!title || !invokeFn || current.slug!==doc.slug) return;
    const submit=dialog.querySelector<HTMLButtonElement>('[type="submit"]')!;
    submit.disabled=true;
    try {
      const text=title+" [Open document](aide-doc:"+documentToken(doc)+")";
      const result=await invokeFn("quick_capture",{slug:doc.slug,text});
      dialog.close();
      if(current.slug!==doc.slug)return;
      if(viewing===null && result.source_label===state.source_label) state=result;
      else if(viewing===todoView) await refresh();
      setToast("Task saved in project checklist · Capture","success"); render();
    } catch(error){submit.disabled=false; dialog.querySelector("output")!.textContent=String(error);}
  };
  dialog.showModal();
}

function fileRows(files: FileEntry[], kind: "tab" | "shared"): string {
  if (kind === "shared" && !files.length && sharedFolder === "outgoing") return `<ul class="rows"><li class="emptyState">No files yet. Drop files here or choose + New.</li></ul>`;
  if (!files.length) return `<ul class="rows"><li class="emptyState">${esc(emptyState(kind === "shared" ? `shared-${sharedFolder}` : "files"))}</li></ul>`;
  return `<ul class="rows">${files.map((f) => `
    <li tabindex="0" class="fileRow${previewCtx?.kind === kind && previewCtx.name === f.name ? " selected" : ""}" ${!f.is_dir ? `draggable="true" data-drag="${esc(f.name)}" data-drag-kind="${kind}"` : ""}
        data-ctx-kind="${kind}" data-ctx-name="${esc(f.name)}" data-ctx-size="${f.size}" data-ctx-dir="${f.is_dir}">
      ${kind === "tab" && thumbs[f.name] ? `<img class="thumb" src="${thumbs[f.name]}" alt="" />` : ""}
      <button class="linkBtn" ${f.is_dir && kind === "tab" ? `data-open-dir="${esc(f.name)}"` : `data-preview-kind="${kind}" data-preview-name="${esc(f.name)}"`}>${kind === "tab" ? "" : f.is_dir ? "▸ " : "· "}${esc(f.name)}</button>
      ${kind === "shared" && incomingFolder() ? `<span class="muted" data-mail-state="${esc(f.name)}">${esc(mailLabel(f.name))}</span>` : ""}
      ${f.is_dir?"":documentActions(kind,f.name)}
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
       <div class="chips"><button id="saveBtn">Save (backup first)</button><span class="muted" id="draftState">${draftText !== preview.text ? "Draft saved locally" : ""}</span></div>`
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
        ${preview.editable ? `<button class="mini" id="discardLocalEdit" ${draftText === preview.text ? "hidden" : ""}>Discard draft</button>` : ""}
        ${preview.image ? "" : `${md ? modeBtn("render", "Render") : ""}${modeBtn("source", "Source")}`}
        ${replyControls()}
        ${md && preview.editable && previewCtx.kind === "shared" && previewCtx.location === "outgoing" && !preview.note ? `<button class="mini" id="attachOutgoing">Attach file</button><input type="file" hidden multiple id="chooseAttachment" />` : ""}
        ${previewCtx.kind === "shared" && previewCtx.location === sharedFolder ? sharedMoveTargets(sharedFolder).map(d =>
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

function folderResults() {
  return folderQuery && !filteredFiles().length ? "<p role=\"status\">No matches in this folder.</p>" : contactSheetHtml()+fileRows(filteredFiles(),"tab");
}
function contactSheetHtml(): string {
  const imgs = filteredFiles().filter((f) => !f.is_dir && thumbs[f.name]);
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
        ${sharedMoveTargets(sharedFolder).includes(folder) ? `data-drop="${folder}"` : ""}>${esc(sharedLabel(folder))} ${folderBadge(folder)}</button>`).join("")}
    </div></nav>
    <div class="sharedCenter">
      <section class="mailList" ${outgoing ? 'id="outgoingList"' : ""}>
        <div class="fileHeading"><h2>${esc(sharedLabel(sharedFolder))}</h2>
          ${outgoing ? `<button id="newHandoff">${savedBrief(current.slug) ? "Resume draft" : "+ New"}</button>` : ""}</div>
        ${outgoing ? '<div class="dropHint">Drop files here to copy to Outgoing</div>' : ""}
        ${listNote ? `<p class="status">${esc(listNote)}</p>` : ""}
        <div class="chips docTools">${(incomingFolder()?["All",...(sharedFolder==="incoming"?["Unread"]:[]),"Drafts","Replied"]:outgoing?["All","Drafts"]:["All"]).map(f=>`<button class="chip" data-mail-filter="${f}" aria-pressed="${f===mailFilter}">${f}</button>`).join("")}</div>
        <div class="mailRows" data-folder="${sharedFolder}">${sharedRows()}</div>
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
    slug, outgoing, key: slug,
    created: (filename: string, original?: string) => afterHandoff(slug, filename, original),
    async names() {
      if (!invokeFn) return demoShared.outgoing.map(f => f.name);
      const files = await invokeFn("list_shared", { slug, folder: "outgoing" }) as FileEntry[];
      return [...files.map(f => f.name), ...Object.values(mail.replies).flat().map(([,file]) => file)];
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
      if (slug !== current.slug) return;
      if (message) setToast(message, failed ? "error" : "success");
      render();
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
interface TaskView { filter:string; query:string; top:number }
function taskKey() { return projectKey(current.slug, "tasks/"+state.source_label); }
function taskView() {
  return readLocal<TaskView>(taskKey()) ?? { filter:"Open", query:"", top:0 };
}
let undoTaskKey = "";
let movingTask: number | null = null;
function taskRows(view:TaskView) {
  const next = state.items.findIndex(t => !t.done);
  let group = -1;
  return state.items.map((item,index) => {
    if (view.filter !== "All" && item.done !== (view.filter === "Completed")) return "";
    if (!(taskTitle(item.text)+" "+(item.section ?? "")).toLowerCase().includes(view.query.toLowerCase())) return "";
    const heading = group !== item.group && item.section ? `<li class="taskHeading"><strong>${esc(item.section)}</strong></li>` : "";
    group = item.group ?? 0;
    return `${heading}<li data-row="${index}" draggable="${!state.readonly_browse && !!invokeFn}" class="${item.done ? "doneItem" : ""} ${next===index?"taskNext":""}">
      <label style="padding-inline-start:${Math.min(item.depth??0,20)}ch"><input type="checkbox" data-task="${index}" ${item.done?"checked":""}>
      ${index===next?'<strong>NEXT</strong>':""}<span>${esc(taskTitle(item.text))}</span></label>${linkedTask(item.text)}
      ${state.readonly_browse || !invokeFn ? "" : `<button class="mini" data-options="${index}" aria-label="Options for ${esc(taskTitle(item.text))}">⋯</button>`}</li>`;
  }).join("") || '<li role="status">No matching tasks</li>';
}
function taskPanel() {
  const view = taskView();
  return `<div class="chips taskBar"><strong>${state.total-state.done} remaining</strong>
    ${["Open","Completed","All"].map(f=>`<button class="chip" data-filter-task="${f}" aria-pressed="${view.filter===f}">${f}</button>`).join("")}
    <input type="search" id="taskQuery" aria-label="Search tasks" placeholder="Search tasks" value="${esc(view.query)}">
    ${undoTaskKey===taskKey()?'<button id="undoTask">Undo</button>':""}</div>
    <ul class="rows taskList">${taskRows(view)}</ul>`;
}
async function changeTask(op:string,index:number,target:number|null=null,title="") {
  if (!invokeFn || (state.readonly_browse && op !== "toggle" && op !== "undo")) return;
  const key = taskKey();
  const slug = current.slug;
  const milestone = viewing;
  const version = state.revision;
  try {
    const result = await invokeFn("task_change",{slug,milestone,source:state.source_label,version,op,index,target,title});
    undoTaskKey = op==="undo" ? "" : key;
    if (current.slug!==slug || viewing!==milestone) return;
    state = result;
    setToast("");
  } catch(e) {
    if (current.slug!==slug || viewing!==milestone) return;
    setToast(String(e),"error");
    await refresh();
  }
  render();
  const list = app.querySelector(".taskList");
  const focus = list?.querySelector<HTMLInputElement>(`[data-task="${index}"]`) ??
    Array.from(list?.querySelectorAll<HTMLInputElement>("[data-task]") ?? []).find(b=>Number(b.dataset.task)>index) ??
    list?.querySelector("input") ?? app.querySelector<HTMLInputElement>("#taskQuery");
  focus?.focus({preventScroll:true});
}
function taskMenu(index:number) {
  const item = state.items[index];
  const dialog = document.createElement("dialog");
  dialog.className="taskMenu";
  dialog.innerHTML=`<form method="dialog"><label>Edit task<input required value="${esc(taskTitle(item.text))}"></label>
    <div class="chips"><button value="edit">Save</button>
    ${item.done?"":'<button value="next" formnovalidate>Make next</button><button value="defer" formnovalidate>Defer to end</button>'}
    <button value="up" formnovalidate>Move up</button><button value="down" formnovalidate>Move down</button>
    <button value="remove" formnovalidate>Remove</button><button value="" formnovalidate>Cancel</button></div></form>`;
  app.append(dialog);
  dialog.onclose=()=>{
    const op=dialog.returnValue;
    const title=dialog.querySelector("input")!.value + item.text.slice(taskTitle(item.text).length);
    dialog.remove();
    if (!op) return;
    if (op==="up" || op==="down") {
      const step=op==="up"?-1:1;
      let target=index+step;
      while(state.items[target] && (state.items[target].depth??0)>(item.depth??0)) target+=step;
      void changeTask("move",index,target,title);
    } else void changeTask(op,index,null,title);
  };
  dialog.showModal();
}
async function chooseTasks() {
  if(!invokeFn || !allowPreviewChange())return;
  const slug=current.slug;
  try {
    await reviewChecklist(slug,invokeFn,async()=>{
      if(slug!==current.slug)return;
      viewing=state.milestones.length?todoView:null;
      await refresh();
      setToast("Checklist saved · "+state.source_label,"success");
      render();
    });
  } catch(error){setToast(String(error),"error");render();}
}

function bindTasks() {
  const list=app.querySelector<HTMLElement>(".taskList");
  if (!list) return;
  const key=taskKey();
  const view=taskView();
  list.scrollTop=view.top;
  list.onscroll=()=>{view.top=list.scrollTop; writeLocal(key,view);};
  function updateRows() {
    view.top=0;
    writeLocal(key,view);
    if (list) {list.innerHTML=taskRows(view); list.scrollTop=0;}
  }
  app.querySelectorAll<HTMLButtonElement>("[data-filter-task]").forEach(button=>button.onclick=()=>{
    view.filter=button.dataset.filterTask!;
    app.querySelectorAll("[data-filter-task]").forEach(b=>b.setAttribute("aria-pressed",String(b===button)));
    updateRows();
  });
  const query=app.querySelector<HTMLInputElement>("#taskQuery")!;
  query.oninput=()=>{view.query=query.value; updateRows();};
  const undo=app.querySelector<HTMLButtonElement>("#undoTask");
  if(undo) undo.onclick=()=>void changeTask("undo",0);
  list.onchange=event=>{
    const box=event.target as HTMLInputElement;
    const index=Number(box.dataset.task);
    if(invokeFn) void changeTask("toggle",index);
    else void act("checklist_toggle",{},()=>{
      const lines=demoMd.split("\n");
      const line=parseChecklist(demoMd)[index].line;
      lines[line]=lines[line].replace(/\[[ xX]?\]/,box.checked?"[x]":"[ ]");
      return lines.join("\n");
    });
  };
  const rowOf=(event:Event)=>(event.target as HTMLElement).closest<HTMLElement>("[data-row]");
  list.onclick=e=>{
    const button=(e.target as HTMLElement).closest<HTMLElement>("[data-options]");
    if(button) taskMenu(Number(button.dataset.options));
  };
  list.oncontextmenu=e=>{
    const row=rowOf(e);
    if(row && !state.readonly_browse && invokeFn){e.preventDefault(); taskMenu(Number(row.dataset.row));}
  };
  list.ondragstart=e=>{
    const row=rowOf(e);
    if(row) {movingTask=Number(row.dataset.row); e.dataTransfer?.setData("text/plain",row.dataset.row!);}
  };
  list.ondragover=e=>{
    if(movingTask===null) return;
    e.preventDefault();
    list.querySelector(".taskDrop")?.classList.remove("taskDrop");
    rowOf(e)?.classList.add("taskDrop");
  };
  list.ondragend=()=>{movingTask=null; list.querySelector(".taskDrop")?.classList.remove("taskDrop");};
  list.ondrop=e=>{
    if(movingTask===null) return;
    e.preventDefault();
    const row=rowOf(e);
    if(row) void changeTask("move",movingTask,Number(row.dataset.row));
    movingTask=null;
  };
}

const startingJobs=new Set<string>();
function jobKey(name:string) {return projectKey(current.slug,"running/"+name);}
function busyJob(name:string) {
  return startingJobs.has(jobKey(name)) || jobs.some(j=>j.status==="running" && (j.label===name || j.label===name+" (dry-run)"));
}
function jobSummary(name:string) {
  const latest=jobs.find(j=>j.label===name);
  const previous=jobs.find(j=>j.label===name && j.status!=="running");
  return `<span class="inlineJob" aria-live="polite">
    ${busyJob(name)?"Running…":""}
    ${previous?`Last · ${esc(previous.status)} · ${esc(previous.started_label)}`:""}
    ${previous?.status==="failed"?`<button class="mini" data-failure="${esc(previous.id)}">Failure log</button>`:""}
    ${latest?.status==="running"?`<button class="mini" data-failure="${esc(latest.id)}">Live log</button>`:""}
  </span>`;
}
function bindJobRows() {
  app.querySelectorAll<HTMLButtonElement>("[data-pin-action]").forEach(b=>b.onclick=()=>{
    toggleId("pinnedActions",b.dataset.pinAction!);
    render();
    Array.from(app.querySelectorAll<HTMLButtonElement>("[data-pin-action]")).find(x=>x.dataset.pinAction===b.dataset.pinAction)?.focus();
  });
  app.querySelectorAll<HTMLButtonElement>("[data-failure]").forEach(b=>b.onclick=()=>{
    const job=jobs.find(j=>j.id===b.dataset.failure);
    if(job) void openLog(job);
  });
  app.querySelectorAll<HTMLButtonElement>("[data-run-action],[data-deploy-dry],[data-deploy-run]").forEach(b=>{
    const name=b.dataset.runAction ?? b.dataset.deployDry ?? b.dataset.deployRun!;
    b.disabled=busyJob(name) || (b.hasAttribute("data-deploy-run") && !deployReady(dryRunDone,name));
  });
}
function panelHtml(keep: { search: string }): string {
  switch (uiTab) {
    case "checklist": return `
      ${state.note ? `<p class="status">${esc(state.note)}</p>` : ""}
      ${taskPanel()}`;
    case "files": return `
      <div class="fileWorkspace"><nav class="folderRail" aria-label="Project folders">
      <div class="chips">${state.tabs.map((t) =>
        `<button class="chip ${t.name === fileTab ? "on" : ""}" data-filetab="${esc(t.name)}" data-drop-tab="${esc(t.name)}">${esc(t.name)}${t.exists ? "" : " (missing)"}${t.readonly ? " · ro" : ""}</button>`).join("")
        || `<span class="muted">No tabs in config.</span>`}</div></nav>
      <section class="fileBrowser">
      ${fileSubdir ? `<div class="chips"><button class="chip" id="upDir">↑ Up</button><span class="muted">${esc(fileTab)} / ${esc(fileSubdir)}</span></div>` : ""}
      ${listNote ? `<p class="status">${esc(listNote)}</p>` : ""}
      ${fileTools()}
      ${listWithPreviewHtml(`<div class="fileColumns"><strong>Name</strong><strong>Size</strong></div><div id="folderResults">${folderResults()}</div>`)}
      <p class="status">Drag to a folder or right-click for file actions.</p></section></div>`;
    case "snippets": return snippetWorkspace();
    case "actions": return `
      <div class="actionWorkspace">
        <section class="commandColumn" aria-label="Project commands">
          <div class="actionHeading"><h2>Actions</h2><button id="addAction">+ Add action</button></div>
          ${state.actions.length ? `<ul class="rows">${[...state.actions].sort((a,b)=>Number(savedIds("pinnedActions").includes(b.name))-Number(savedIds("pinnedActions").includes(a.name))).map(a => `<li class="fileRow">
            <div><strong>${esc(a.name)}</strong><span class="muted">${[
              a.readonly && "Read-only", a.detached && "Detached", a.confirm && "Confirmation required"
            ].filter(Boolean).join(" · ")}</span></div>
            ${jobSummary(a.name)}
            <button class="mini" data-pin-action="${esc(a.name)}" aria-pressed="${savedIds("pinnedActions").includes(a.name)}" aria-label="Pin ${esc(a.name)}">${savedIds("pinnedActions").includes(a.name)?"Unpin":"Pin"}</button>
            <button class="mini" data-run-action="${esc(a.name)}" data-confirm="${a.confirm}">Run</button>
            ${jobMenu(a.name,false)}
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
            ${jobMenu(h.name,true)}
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
      <div class="chips"><button id="chooseTasks">Choose checklist</button><span class="muted">Compare TODO.md and AIDE/TODO.md and review imports.</span></div>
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
        <li tabindex="0" class="muted">Local-first project hub. Standard folder: Project checklist (state) · AGENTS.md (assistant scope) · context/milestones/M{n}.md. No accounts, no telemetry; config is code-adjacent — only load configs you trust.</li>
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

interface SavedHousekeeping {
  name:string;
  source_glob:string;
  dest:string;
  confirm:boolean;
  undo:boolean;
}
function jobMenu(name:string,housekeeping:boolean) {
  return `            <button type="button" class="actionDots" data-housekeeping="${housekeeping}" data-action-menu="${esc(name)}" aria-label="More options for ${esc(name)}" aria-expanded="false" aria-haspopup="menu">⋯</button>
            <div popover="auto" role="menu" class="actionMenu" aria-label="${esc(name)}">
              <button type="button" role="menuitem" data-manage="edit">Edit</button>
              <button type="button" role="menuitem" data-manage="delete">Delete</button>
            </div>`;
}
interface SavedAction {
  name:string;
  command:string[];
  cwd:string|null;
  confirm:boolean|null;
  readonly:boolean;
  detached:boolean;
  timeout_minutes:number|null;
}
function updateActionPins(oldName:string,newName?:string) {
  const pins=savedIds("pinnedActions");
  if(!pins.includes(oldName))return;
  const updated=pins.filter(id=>id!==oldName);
  if(newName)updated.unshift(newName);
  writeLocal(projectKey(current.slug,"pinnedActions"),updated);
}
async function manageAction(name:string,remove:boolean,housekeeping:boolean) {
  const slug=current.slug;
  if(!invokeFn || busyJob(name)) {
    setToast(invokeFn?"Wait for the action to finish.":"Open AIDE desktop to manage actions.","error");
    render();return;
  }
  try {
    const original:SavedAction|SavedHousekeeping=await invokeFn("action_details",{slug,name,housekeeping});
    if(current.slug!==slug)return;
    if(!remove) {openJobForm(housekeeping?"housekeeping":"action",original);return;}
    const dialog=document.createElement("dialog");
    dialog.className="handoff jobForm";
    dialog.setAttribute("aria-labelledby","deleteActionTitle");
    dialog.innerHTML=`<form><h2 id="deleteActionTitle">Delete ${esc(name)}?</h2>
      <p>Remove this ${housekeeping?"housekeeping rule":"action"} from ${esc(current.name)}. AIDE backs up the project configuration and keeps existing logs.</p>
      <output role="alert"></output>
      <div class="handoffFoot"><button type="button" autofocus>Cancel</button><button type="submit">Delete ${housekeeping?"rule":"action"}</button></div></form>`;
    document.body.append(dialog);
    const cancel=dialog.querySelector("button")!;
    const submit=dialog.querySelector<HTMLButtonElement>("[type=submit]")!;
    cancel.onclick=()=>dialog.close();
    dialog.onclose=()=>dialog.remove();
    dialog.oncancel=e=>{if(submit.disabled)e.preventDefault();};
    dialog.querySelector("form")!.onsubmit=async event=>{
      event.preventDefault();
      if(submit.disabled || slug!==current.slug || !invokeFn)return;
      submit.disabled=cancel.disabled=true;
      try {
        await invokeFn("change_project_action",{slug,original,draft:null});
        dialog.close();
        if(current.slug!==slug)return;
        if(housekeeping) delete hkUndo[name];
        else updateActionPins(name);
        setToast(name+" deleted.","success");
        await refresh();
      } catch(error) {
        cancel.disabled=submit.disabled=false;
        dialog.querySelector("output")!.textContent=String(error);
      }
    };
    dialog.showModal();
  } catch(error) {
    if(current.slug===slug){setToast(String(error),"error");render();}
  }
}
function bindActionMenus() {
  app.querySelectorAll<HTMLButtonElement>("[data-action-menu]").forEach(trigger=>{
    const menu=trigger.nextElementSibling as HTMLElement;
    const name=trigger.dataset.actionMenu!;
    const items=Array.from(menu.querySelectorAll("button"));
    menu.ontoggle=()=>{
      const open=menu.matches(":popover-open");
      trigger.setAttribute("aria-expanded",String(open));
      if(!open)return;
      const rect=trigger.getBoundingClientRect();
      menu.style.left=Math.max(4,rect.right-menu.offsetWidth)+"px";
      menu.style.top=(rect.bottom+menu.offsetHeight+6>innerHeight?Math.max(4,rect.top-menu.offsetHeight-4):rect.bottom+4)+"px";
      items[0].focus({preventScroll:true});
    };
    trigger.onclick=()=>menu.togglePopover();
    trigger.onkeydown=e=>{
      if(e.key==="ArrowDown"){e.preventDefault();menu.showPopover();}
    };
    menu.onkeydown=e=>{
      if(e.key==="Escape"){e.preventDefault();e.stopPropagation();menu.hidePopover();trigger.focus();return;}
      if(e.key==="ArrowDown" || e.key==="ArrowUp"){
        e.preventDefault();
        items[document.activeElement===items[0]?1:0].focus();
      }
    };
    items.forEach(item=>item.onclick=()=>{
      menu.hidePopover();
      trigger.focus();
      void manageAction(name,item.dataset.manage==="delete",trigger.dataset.housekeeping==="true");
    });
  });
}
function openJobForm(kind: "action" | "housekeeping", original?:SavedAction|SavedHousekeeping) {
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
    <h2 id="jobFormTitle">${housekeeping ? (original?"Edit housekeeping":"Add housekeeping") : original ? "Edit action" : "Add action"}</h2>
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
  if(original && "source_glob" in original) {
    const split=Math.max(original.source_glob.lastIndexOf("/"), original.source_glob.lastIndexOf("\\"));
    input("name").value=original.name;
    input("source").value=original.source_glob.slice(0,split+1).replace(/([^:])[\\\/]$/, "$1");
    input("pattern").value=original.source_glob.slice(split+1);
    input("dest").value=original.dest;
  } else if(original && "command" in original) {
    input("name").value=original.name;
    input("program").value=original.command[0] ?? "";
    input("args").value=original.command.slice(1).join("\n");
    input("cwd").value=original.cwd ?? "";
    input("confirm").checked=original.confirm ?? false;
    input("readonly").checked=original.readonly;
    input("detached").checked=original.detached;
    input("minutes").value=String(original.timeout_minutes ?? "");
  }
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
    const rawArgs=input("args").value;
    const args = original && "command" in original && rawArgs===original.command.slice(1).join("\n").replace(/\r\n?/g,"\n")
      ? original.command.slice(1) : rawArgs.split(/\r?\n/).filter(line => line.trim().length);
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
      if(original) {
        await invoke("change_project_action",{slug,original,draft:job});
        if(current.slug===slug) {
          if(housekeeping) delete hkUndo[original.name];
          else if(original.name!==job.name) updateActionPins(original.name,job.name);
        }
      } else await invoke("add_project_job", { slug, draft: job });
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

function updateBackgroundStatus() {
  const now = app.querySelector(".headerNow");
  if (now) now.innerHTML = `<span class="label">NOW</span> ${esc(nowText(jobs))}`;
  const bell = app.querySelector("#bellBtn");
  const unread = unreadCount(notifications);
  if (bell) bell.innerHTML = `Notifications${unread ? ` <span class="badge bellBadge">${unread}</span>` : ""}`;
  const actionTab = app.querySelector("[data-uitab=actions]");
  const running = runningJobs(jobs).length;
  if (actionTab) actionTab.innerHTML = `Actions${running ? ` <span class="badge">${running} running</span>` : ""}`;
  const panel = app.querySelector(".jobColumn");
  if (uiTab === "actions" && panel) {
    const template = document.createElement("template");
    template.innerHTML = panelHtml({ search: "" });
    const next = template.content.querySelector(".jobColumn")!;
    const rows = panel.querySelector(":scope > .rows,:scope > .muted");
    const updated = next.querySelector(":scope > .rows,:scope > .muted");
    if (rows && updated && rows.outerHTML !== updated.outerHTML) {
      const scroll = rows.scrollTop;
      const focused = document.activeElement as HTMLElement | null;
      const oldButtons = new Map(Array.from(rows.querySelectorAll<HTMLButtonElement>("[data-job-log]"), b => [b.dataset.jobLog, b] as const));
      updated.querySelectorAll<HTMLButtonElement>("[data-job-log]").forEach(b => {
        const existing = oldButtons.get(b.dataset.jobLog);
        if (existing) b.replaceWith(existing);
        else b.onclick = () => { const j = jobs.find(job => job.id === b.dataset.jobLog); if (j) void openLog(j); };
      });
      rows.replaceWith(updated);
      updated.scrollTop = scroll;
      if (focused && updated.contains(focused)) focused.focus({ preventScroll: true });
    }
    app.querySelectorAll<HTMLButtonElement>("[data-run-action]").forEach(b=>{
      const info=b.parentElement?.querySelector(".inlineJob");
      const updated=jobSummary(b.dataset.runAction!);
      if(info && info.outerHTML!==updated) {
        const focused=info.contains(document.activeElement);
        const row=info.parentElement;
        info.outerHTML=updated;
        if(focused) row?.querySelector<HTMLButtonElement>("[data-failure],[data-pin-action]")?.focus({preventScroll:true});
      }
    });
    bindJobRows();
  }
  if (toast && !app.querySelector(".toast")) {
    const note = document.createElement("p");
    note.className = "toast toast-" + toast.kind;
    note.setAttribute("role", "status");
    note.textContent = toast.text;
    const dismiss = document.createElement("button");
    dismiss.className = "mini"; dismiss.textContent = "×"; dismiss.setAttribute("aria-label", "Dismiss");
    dismiss.onclick = () => { setToast(""); note.remove(); };
    note.append(" ", dismiss);
    app.querySelector(".pinned")?.append(note);
  }
}

async function pollJobsNotifications() {
  if (!invokeFn) return;
  try {
    const revision = notificationRevision;
    const slug = current.slug;
    const [nextJobs, nextNotes] = await Promise.all([
      invokeFn("list_jobs", { slug: current.slug }) as Promise<JobInfo[]>,
      invokeFn("notifications_poll", { slug: current.slug }) as Promise<NotificationInfo[]>,
    ]);
    if (revision !== notificationRevision || slug !== current.slug) return;
    const doneToast = finishedToast(jobs, nextJobs);
    for (const deploy of state.deploys) {
      const dryLabel=deploy.name+" (dry-run)";
      const last=nextJobs.find(j=>j.label===dryLabel || j.label===deploy.name);
      dryRunDone[deploy.name]=last?.label===dryLabel && last.status==="done" && !startingJobs.has(jobKey(deploy.name));
    }
    const changed = JSON.stringify([nextJobs, nextNotes]) !== JSON.stringify([jobs, notifications]);
    jobs = nextJobs; notifications = nextNotes;
    if (doneToast && !toast && !preference("quiet")) setToast(doneToast, "success");
    if (changed) updateBackgroundStatus();
    if (changed || uiTab === "shared") void syncMail();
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
    if (!preference("quiet")) setToast(`${label}: done. Log ${job.log_name}`, "success");
    onDone?.(); render();
  }, 800);
}

async function startJob(cmd: string, name: string, demoDone?: () => void) {
  if(busyJob(name))return;
  const slug=current.slug;
  const key=jobKey(name);
  startingJobs.add(key);
  bindJobRows();
  try {
    if (invokeFn) {
      const job = await invokeFn(cmd, { slug: current.slug, name, stamp: localStamp() }) as JobInfo;
      if(slug!==current.slug)return;
      jobs = [job, ...jobs.filter((j) => j.id !== job.id)];
      setToast(`${name} running. Log ${job.log_name}`, "success");
      render();
      setTimeout(pollJobsNotifications, 1500);
    } else demoJob(cmd === "deploy_dry_run" ? `${name} (dry-run)` : name, demoDone);
  } catch (e) { if(current.slug===slug){setToast(String(e), "error"); render();} }
  finally { startingJobs.delete(key); if(current.slug===slug) bindJobRows(); }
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
  const key = projectKey(current.slug, "next");
  expandedTask = readLocal<string>(key) === task ? task : "";
  const parts = task.split(/\s+—\s+|\n/);
  const action = parts.find(part => /^(check|run|open|review|verify)\s/i.test(part));
  const title = action ? action.split(/\.\s+/)[0] : parts[0];
  const summary = title.length > 95 ? title.slice(0, 95).replace(/\s+\S*$/, "") + "…" : title;
  return `${esc(summary)}<details id="taskDetails" ${expandedTask === task ? "open" : ""}><summary>Details</summary>${esc(task)}</details>`;
}

function render() {
  const oldPane = app.querySelector<HTMLElement>(".previewPane,.modalCard");
  const oldPaneKey = oldPane?.dataset.reader;
  const previousList = app.querySelector(".snippetList");
  if (previousList && snippetProject === current.slug) snippetScroll = previousList.scrollTop;
  const activeEditor = app.querySelector<HTMLTextAreaElement>("#editor:focus");
  const oldEditorKey = activeEditor?.dataset.documentKey;
  const oldMail = app.querySelector<HTMLElement>(".mailRows");
  const mailScroll = oldMail?.dataset.folder === sharedFolder ? oldMail.scrollTop : 0;
  const fileScroll = app.querySelector(".fileBrowser .splitList")?.scrollTop ?? 0;
  const paneScroll = app.querySelector(".previewPane,.modalCard")?.scrollTop ?? 0;
  const keep = {
    capture: readLocal<string>(projectKey(current.slug, "capture")) ?? "",
    search: document.querySelector<HTMLInputElement>("#snipSearch")?.value ?? "",
    editor: previewMode === "edit"
      ? document.querySelector<HTMLTextAreaElement>("#editor")?.value ?? null : null,
  };
  const tabBtn = (id: UiTab, label: string, badge = "") =>
    `<button role="tab" aria-selected="${uiTab === id}" class="tabBtn ${uiTab === id ? "on" : ""}" data-uitab="${id}">${label}${badge ? ` <span class="badge">${badge}</span>` : ""}</button>`;
  app.innerHTML = `
  <div class="pinned ${preference("focus")?"focused":""}">
  <header>
    <img class="logo" src="/logo.png" alt="AIDE" />
    <strong class="srOnly">AIDE</strong>
    <select id="picker" aria-label="Project">
      ${projects.map((p) => `<option value="${p.slug}" ${p.slug === current.slug ? "selected" : ""}>${esc(p.name)}${p.ok ? "" : " ⚠"}</option>`).join("")}
      <option value="+existing" ${invokeFn ? "" : "disabled"}>+ Add existing project</option>
      <option value="+new" ${invokeFn ? "" : "disabled"}>+ New project</option>
    </select>
    ${state.milestones.length ? `<select id="milestone" aria-label="Milestone">
      <option value="${todoView}" ${viewing===todoView?"selected":""}>TODO.md</option>
      <option value="" ${viewing === null ? "selected" : ""}>Current${state.current_milestone ? ` (M${state.current_milestone})` : ""}</option>
      ${state.milestones.map((m) => `<option value="${m.n}" ${viewing === m.n ? "selected" : ""}>${m.label}${m.current ? " · current" : ""}</option>`).join("")}
    </select>` : `<button id="addMilestones">+ Add milestones</button>`}
    <div class="headerNow"><span class="label">NOW</span> ${esc(nowText(jobs))}</div>
    <button id="focusMode" aria-pressed="${preference("focus")}">${preference("focus")?"Exit focus":"Focus"}</button>
    <button id="resumeNote" aria-expanded="${!!readLocal<string>(projectKey(current.slug,"leftOff"))}">Where I left off</button>
    <span class="timer" id="timer" title="Session">00:00</span>
    <button id="bellBtn" aria-label="Notifications" aria-expanded="${bellOpen}">Notifications${unreadCount(notifications) ? ` <span class="badge bellBadge">${unreadCount(notifications)}</span>` : ""}</button>
  </header>
  ${bellOpen ? `<section class="bellPanel" aria-label="Notifications">
    <div class="chips"><strong>Notifications</strong>
      <button class="mini" id="markReadBtn">Mark all read</button>
      <label><input type="checkbox" id="quietMode" ${preference("quiet")?"checked":""}> Quiet job alerts</label>
      <button class="mini" id="clearNotesBtn" ${notifications.length ? "" : "disabled"}>Clear</button>
      <button class="mini" id="closeBellBtn">Close \u2715</button></div>
    <ul class="rows">${notifications.map((n) => `<li tabindex="0" class="${n.read ? "doneItem" : ""}">
      <div>${esc(n.title)} <span class="muted">${esc(n.body)} · ${esc(n.created_label)}</span></div>
      <button class="dismissNote" data-dismiss-note="${esc(n.id)}" aria-label="Dismiss ${esc(n.title)}" title="Dismiss">×</button></li>`).join("")
      || `<li class="emptyState">${esc(emptyState("notifications"))}</li>`}</ul>
  </section>` : ""}
  <section class="strip">

    <div class="next"><div class="label">NEXT · ${state.done}/${state.total} · ${esc(state.source_label)}${state.readonly_browse ? " · checkboxes only" : ""}</div>
    <div class="nextText">${preference("focus") && state.next ? compactNext(taskTitle(state.next)) : nextSummary(taskTitle(state.next ?? "All clear"))}</div></div>
    <div class="btns">
      <button id="doneBtn" title="Done (Alt+D)" ${!state.next || state.readonly_browse ? "disabled" : ""}>✓ Done</button>
      <button id="skipBtn" title="Skip (Alt+S)" ${!state.next || state.readonly_browse ? "disabled" : ""}>Skip ↓</button>
    </div>
  </section>
  <div id="leftOffRow" hidden><label>Where I left off <textarea id="leftOffText" rows="2">${esc(readLocal<string>(projectKey(current.slug,"leftOff"))??"")}</textarea></label><button id="clearLeft">Clear</button><button id="hideLeft">Close</button></div>
  <div class="captureRow">
    <select id="captureDestination" aria-label="Quick capture destination">
      <option value="task">Task</option><option value="note">Note</option>
      <option value="snippet">Snippet</option><option value="outgoing">Outgoing handoff</option>
    </select>
    <input id="capture" aria-label="Quick capture" placeholder="Quick capture → Project tasks (Enter · Ctrl+K)" value="${esc(keep.capture)}" />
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

    ${tabBtn("shared", "Shared", mail.incoming ? String(mail.incoming) : "")}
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
    const content = previewDrafts.get(doc) ?? doc.text;
    const key = localEditKey();
    bindMarkdownEditor(app, content, text => {
      if (text === doc.text) previewDrafts.delete(doc); else previewDrafts.set(doc, text);
      const status = app.querySelector("#draftState");
      unsavedLocally = !writeLocal(key, text === doc.text ? null : { saved: doc.text, draft: text });
      if (status) status.textContent = unsavedLocally ? "Draft storage full. Save before leaving." : text === doc.text ? "" : "Draft saved locally";
      const reset = app.querySelector<HTMLButtonElement>("#discardLocalEdit");
      if (reset) reset.hidden = text === doc.text;
    });
  }
  const source = app.querySelector<HTMLTextAreaElement>("#editor");
  if (source && !source.hidden) {
    source.dataset.documentKey = localEditKey();
    if (activeEditor && oldEditorKey && oldEditorKey === source.dataset.documentKey && !previewJustOpened) {
      source.focus({ preventScroll: true });
      source.setSelectionRange(activeEditor.selectionStart, activeEditor.selectionEnd);
      source.scrollTop = activeEditor.scrollTop;
      source.scrollLeft = activeEditor.scrollLeft;
    }
  }
  const readingPane = app.querySelector<HTMLElement>(".previewPane,.modalCard");
  if (readingPane && previewCtx) {
    readingPane.dataset.reader = localEditKey();
    if (oldPaneKey === readingPane.dataset.reader) readingPane.scrollTop = paneScroll;
  }
  if (previewJustOpened) {
    previewJustOpened = false;
    document.querySelector<HTMLButtonElement>("#closePreviewBtn")?.focus();
  }
  document.querySelector<HTMLSelectElement>("#picker")!.onchange = (e) => {
    const picker = e.target as HTMLSelectElement;
    if (!allowPreviewChange()) { picker.value = current.slug; return; }
    rememberPlace();
    if (picker.value === "+new" || picker.value === "+existing") {
      const importing = picker.value === "+existing";
      picker.value = current.slug;
      newWorkspace(async slug => {
        try {
          projects = await invokeFn!("list_projects") as ProjectInfo[];
          const project = projects.find(p => p.slug === slug);
          if (!project) throw new Error("Project saved. Reopen AIDE to refresh the project list.");
          sharedFolder = "incoming"; sharedFiles = []; lastUndo = null;
          rememberPlace();
          current = project;
          rememberProject();
          viewing = null; fileTab = ""; fileSubdir = ""; dryRunDone = {}; logView = null; jobs = [];
          await resumeWorkspace();
          await pollJobsNotifications();
          if(importing && slug===current.slug)await chooseTasks();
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
    void resumeWorkspace().then(pollJobsNotifications);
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
    finishTask(false, { slug: current.slug, milestone: viewing }, () => applyDone(demoMd));
  document.querySelector<HTMLButtonElement>("#skipBtn")!.onclick = () =>
    finishTask(true, { slug: current.slug, milestone: viewing }, () => applySkip(demoMd));
  bindTasks();
  const pinned = app.querySelector<HTMLElement>(".pinned")!;
  const focusMode = app.querySelector<HTMLButtonElement>("#focusMode")!;
  focusMode.onclick=()=>{
    const active = !preference("focus");
    writeLocal(projectKey(current.slug,"focus"),active);
    pinned.classList.toggle("focused",active);
    focusMode.textContent=active?"Exit focus":"Focus";
    focusMode.setAttribute("aria-pressed",String(active));
    const next=pinned.querySelector<HTMLElement>(".nextText")!;
    next.innerHTML=active && state.next ? compactNext(taskTitle(state.next)) : nextSummary(taskTitle(state.next ?? "All clear"));
  };
  const quiet=app.querySelector<HTMLInputElement>("#quietMode");
  if(quiet) quiet.onchange=()=>{writeLocal(projectKey(current.slug,"quiet"),quiet.checked);};
  const noteKey=projectKey(current.slug,"leftOff");
  const noteButton=app.querySelector<HTMLButtonElement>("#resumeNote")!;
  const noteRow=app.querySelector<HTMLElement>("#leftOffRow")!;
  const noteField=app.querySelector<HTMLTextAreaElement>("#leftOffText")!;
  function showNote(show:boolean) {
    noteRow.hidden=!show;
    noteButton.setAttribute("aria-expanded",String(show));
    if(show) noteField.focus();
    else noteButton.focus();
  }
  noteRow.hidden=!noteVisible;
  noteButton.setAttribute("aria-expanded",String(noteVisible));
  noteButton.onclick=()=>{noteVisible=noteRow.hidden; showNote(noteVisible);};
  noteField.oninput=()=>{
    if(!writeLocal(noteKey,noteField.value||null)) noteField.setCustomValidity("Unable to save locally.");
    else noteField.setCustomValidity("");
    if(!noteField.validity.valid) noteField.reportValidity();
  };
  app.querySelector<HTMLButtonElement>("#clearLeft")!.onclick=()=>{
    noteField.value="";
    writeLocal(noteKey,null);
    noteField.focus();
  };
  app.querySelector<HTMLButtonElement>("#hideLeft")!.onclick=()=>{noteVisible=false; showNote(false);};
  noteField.onkeydown=e=>{if(e.key==="Escape"){e.stopPropagation(); noteVisible=false; showNote(false);}};
  pinned.querySelector(".captureRow")!.addEventListener("focusout",()=>{
    requestAnimationFrame(()=>{if(!pinned.querySelector(".captureRow :focus")) pinned.classList.remove("showCapture");});
  });
  const capture = app.querySelector<HTMLInputElement>("#capture")!;
  const destination = app.querySelector<HTMLSelectElement>("#captureDestination")!;
  const captureButton=app.querySelector<HTMLButtonElement>("#captureBtn")!;
  const slugAtCapture=current.slug;
  const captureKey=projectKey(slugAtCapture,"capture");
  const destinationKey=projectKey(slugAtCapture,"captureDestination");
  capture.value=readLocal<string>(captureKey) ?? "";
  destination.value=capture.value ? readLocal<string>(destinationKey) ?? "task" : "task";
  function updateCapture() {
    const task=destination.value==="task";
    capture.placeholder=task?"Quick capture → Project tasks (Enter · Ctrl+K)":"Quick capture · Enter to open editor";
    captureButton.textContent=task?"Capture":"Continue";
    captureButton.disabled=pendingCaptures.has(slugAtCapture);
  }
  updateCapture();
  destination.onchange=()=>{
    writeLocal(destinationKey,destination.value);
    updateCapture();
  };
  capture.oninput=()=>{
    writeLocal(captureKey,capture.value || null);
    if(!capture.value){destination.value="task";writeLocal(destinationKey,null);updateCapture();}
  };
  const doCapture=async()=>{
    const text=capture.value;
    if(!text.trim() || pendingCaptures.has(slugAtCapture))return;
    writeLocal(captureKey,text);
    writeLocal(destinationKey,destination.value);
    const kind=destination.value;
    const saved=()=>{
      if(readLocal<string>(captureKey)===text)writeLocal(captureKey,null);
      if(current.slug!==slugAtCapture)return;
      const field=app.querySelector<HTMLInputElement>("#capture");
      if(field && field.value!==text)return;
      if(field)field.value="";
      const selector=app.querySelector<HTMLSelectElement>("#captureDestination");
      if(selector)selector.value="task";
      writeLocal(destinationKey,null);
      destination.value="task";
      updateCapture();
    };
    if(kind==="note" || kind==="snippet"){captureEditor(kind,text,saved);return;}
    if(kind==="outgoing"){
      newHandoff(outgoingWorkspace(),undefined,{text,saved});
      return;
    }
    pendingCaptures.add(slugAtCapture);
    updateCapture();
    try {
      if(invokeFn){
        const result=await invokeFn("quick_capture",{slug:slugAtCapture,text});
        saved();
        if(current.slug!==slugAtCapture)return;
        if(viewing===null) state=result;
        else await refresh();
      } else {
        const updated=applyCapture(demoMd,text);
        if(updated===null)return;
        demoMd=updated;
        state=demoState(current.slug);
        saved();
      }
      if(current.slug===slugAtCapture)setToast("Task saved in project checklist","success");
    } catch(error){
      if(current.slug===slugAtCapture)setToast(String(error),"error");
    } finally {
      pendingCaptures.delete(slugAtCapture);
      if(current.slug===slugAtCapture){
        const focused=document.activeElement?.id==="capture";
        render();
        if(focused)openCapture();
      }
    }
  };
  captureButton.onclick=()=>void doCapture();
  capture.onkeydown=e=>{if(e.key==="Enter" && !e.isComposing){e.preventDefault();void doCapture();}};
  app.querySelectorAll<HTMLButtonElement>("[data-uitab]").forEach((b) =>
    b.onclick = () => openTab(b.dataset.uitab as UiTab));
  app.querySelectorAll<HTMLButtonElement>("[data-filetab]").forEach((b) =>
    b.onclick = () => { if (!allowPreviewChange()) return; folderQuery=""; fileTab = b.dataset.filetab!; fileSubdir = ""; loadTabFiles(); });
  bindDocuments();
  wireOutgoing();
  wireReplies();
  rememberPlace();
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
      if (unsavedLocally && dirtyPreview()
          && !window.confirm("Discard unsaved edits?")) return;
      mailFilter="All"; sharedFolder = b.dataset.shared as SharedFolder; loadShared();
    });
  app.querySelectorAll<HTMLButtonElement>("[data-open-dir]").forEach((b) =>
    b.onclick = () => { if (!allowPreviewChange()) return; folderQuery=""; fileSubdir = joinSubdir(fileSubdir, b.dataset.openDir!); loadTabFiles(); });
  const upDir = document.querySelector<HTMLButtonElement>("#upDir");
  if (upDir) upDir.onclick = () => { if (!allowPreviewChange()) return; folderQuery=""; fileSubdir = parentSubdir(fileSubdir); loadTabFiles(); };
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

        if (unsavedLocally && dirtyPreview()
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
    if (taskDetails.isConnected) {
      expandedTask = taskDetails.open ? state.next ?? "" : "";
      writeLocal(projectKey(current.slug, "next"), expandedTask);
    }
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
  if (toastClose) toastClose.onclick = () => { setToast(""); lastUndo = null; toastClose.closest(".toast")?.remove(); };
  const checklistButton=app.querySelector<HTMLButtonElement>("#chooseTasks");
  if(checklistButton) checklistButton.onclick=()=>void chooseTasks();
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
  const discard = app.querySelector<HTMLButtonElement>("#discardLocalEdit");
  if (discard && preview) discard.onclick = () => {
    if (!preview || !window.confirm("Discard this local draft and return to the saved file?")) return;
    if (!writeLocal(localEditKey(), null)) { setToast("Cannot discard the saved draft.", "error"); render(); return; }
    previewDrafts.delete(preview);
    unsavedLocally = false; render();
  };
  const saveBtn = document.querySelector<HTMLButtonElement>("#saveBtn");
  if (saveBtn && previewCtx) saveBtn.onclick = async () => {
    const text = editorValue() ?? preview?.text ?? document.querySelector<HTMLTextAreaElement>("#editor")!.value;
    const editingKey = localEditKey();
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
        if (latest !== null && latest !== text) {
          previewDrafts.set(saved, latest);
          unsavedLocally = !writeLocal(editingKey, { saved: text, draft: latest });
        } else {
          writeLocal(editingKey, null);
          unsavedLocally = false;
        }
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
  bindActionMenus();
  const addAction = app.querySelector<HTMLButtonElement>("#addAction");
  if (addAction) addAction.onclick = () => openJobForm("action");
  const addHousekeeping = app.querySelector<HTMLButtonElement>("#addHousekeeping");
  if (addHousekeeping) addHousekeeping.onclick = () => openJobForm("housekeeping");
  bindJobRows();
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
    if(busyJob(name) || !deployReady(dryRunDone,name))return;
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
    writeLocal(projectKey(current.slug,"snippetQuery"),snippetQuery);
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
    writeLocal(projectKey(current.slug,"snippetScope"),snippetFilter);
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
  bindSnippetLists();
  const copy = app.querySelector<HTMLButtonElement>("#snippetCopy");
  if (copy && active) copy.onclick = async () => {
    try {
      const slug=current.slug;
      await writeClipboard(active.body);
      if(slug!==current.slug)return;
      writeLocal(projectKey(slug,"copiedSnippets"),[active.id,...savedIds("copiedSnippets").filter(id=>id!==active.id)].slice(0,10));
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
    case "focus-capture": openCapture(); break;
    case "refresh": refresh(); break;
    case "done": if (state.next && !state.readonly_browse)
      finishTask(false, { slug: current.slug, milestone: viewing }, () => applyDone(demoMd)); break;
    case "skip": if (state.next && !state.readonly_browse)
      finishTask(true, { slug: current.slug, milestone: viewing }, () => applySkip(demoMd)); break;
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
