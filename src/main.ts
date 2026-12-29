import "./style.css";
import { parseChecklist, applyDone, applySkip, applyCapture } from "./lib/checklist";
import { searchSnippets, parseTags, type Snippet } from "./lib/snippets";
import { SHARED_FOLDERS, sharedMoveTargets, formatSize, stripTxtMarker, tabMoveTargets, isTextName, isImageName, joinSubdir, parentSubdir, type SharedFolder } from "./lib/files";
import { renderMarkdown, isMarkdownName } from "./lib/markdown";
import { parsePreviewLayout, shouldClosePreview, hasUnsavedEdits, PREVIEW_LAYOUT_KEY, type PreviewLayout } from "./lib/preview";

interface ProjectInfo { slug: string; name: string; ok: boolean; warnings: string[]; errors: string[] }
interface Item { text: string; done: boolean }
interface MilestoneInfo { n: number; label: string; current: boolean }
interface TabInfo { name: string; kind: string; readonly: boolean; exists: boolean }
interface ProjectState {
  slug: string; name: string; todo_exists: boolean; agents_exists: boolean;
  agents_preview: string; milestones: MilestoneInfo[];
  current_milestone: number | null; viewing_milestone: number | null;
  readonly_browse: boolean; source_label: string; items: Item[];
  next: string | null; done: number; total: number; note: string;
  tabs: TabInfo[]; shared_root: string | null;
}
interface FileEntry { name: string; is_dir: boolean; size: number }
interface Preview { title: string; text: string; note: string; path: string; editable: boolean; image?: string | null }
type UiTab = "checklist" | "files" | "snippets" | "agents" | "shared";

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
  archive: [],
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
    shared_root: "C:\\srv\\shared",
  };
}

const app = document.querySelector<HTMLDivElement>("#app")!;
const started = Date.now();
let projects: ProjectInfo[] = [
  { slug: "colony-drift", name: "Colony Drift", ok: true, warnings: [], errors: [] },
  { slug: "frank", name: "FRANK", ok: true, warnings: [], errors: [] },
];
let current = projects[0];
let viewing: number | null = null;
let state: ProjectState = demoState(current.slug);
let snippets: Snippet[] = demoSnippets;
let toast = "";
let invokeFn: ((cmd: string, args?: Record<string, unknown>) => Promise<any>) | null = null;

// Tabs under the NOW bar. Checklist is the default landing tab.
let uiTab: UiTab = "checklist";
let fileTab = "";               // selected config tab name (Files panel)
let fileSubdir = "";            // relative subfolder inside fileTab
let thumbs: Record<string,string> = {}; // contact-sheet data URLs by name
let tabFiles: FileEntry[] = [];
let sharedFolder: SharedFolder = "incoming";
let sharedFiles: FileEntry[] = [];
let preview: Preview | null = null;
let previewCtx: { kind: "tab" | "shared" | "agents"; location: string; name: string } | null = null;
let previewMode: "render" | "source" | "edit" = "source";
// Modal overlay by default; split = list left / preview right. Remembered.
let previewLayout: PreviewLayout = parsePreviewLayout(
  (() => { try { return localStorage.getItem(PREVIEW_LAYOUT_KEY); } catch { return null; } })());
let previewJustOpened = false;
let listNote = "";
type Undo =
  | { type: "move-tab"; name: string; from: string; to: string }
  | { type: "move-shared"; name: string; from: SharedFolder; to: SharedFolder }
  | { type: "rename"; kind: "tab" | "shared"; location: string; from: string; to: string }
  | { type: "stored"; kind: "tab" | "shared"; location: string; name: string; bucket: string; stored: string };
let lastUndo: { label: string; undo: Undo } | null = null;
let ctxMenu: { x: number; y: number; kind: "tab" | "shared"; name: string; size: number; isDir: boolean } | null = null;

async function init() {
  try {
    const { invoke } = await import("@tauri-apps/api/core");
    invokeFn = invoke as any;
    const list = await invokeFn!("list_projects") as ProjectInfo[];
    if (list.length) { projects = list; current = list[0]; }
    snippets = await invokeFn!("snippets_list") as Snippet[];
    await refresh();
  } catch { render(); }
}

async function refresh() {
  if (invokeFn) {
    try {
      state = await invokeFn("get_project_state", { slug: current.slug, milestone: viewing });
    } catch (e) { toast = String(e); }
  } else state = demoState(current.slug);
  if (!state.tabs.some((t) => t.name === fileTab)) fileTab = state.tabs[0]?.name ?? "";
  render();
}

async function loadTabFiles() {
  preview = null; previewCtx = null; listNote = "";
  if (!fileTab) { tabFiles = []; render(); return; }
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
  render();
}

async function loadShared() {
  preview = null; previewCtx = null; listNote = "";
  try {
    sharedFiles = invokeFn
      ? await invokeFn("list_shared", { slug: current.slug, folder: sharedFolder })
      : demoShared[sharedFolder];
  } catch (e) { sharedFiles = []; listNote = String(e); }
  render();
}

async function openTab(tab: UiTab) {
  uiTab = tab; preview = null; previewCtx = null;
  if (tab === "files") return loadTabFiles();
  if (tab === "shared") return loadShared();
  render();
}

async function act(cmd: string, args: Record<string, unknown>, demo: () => string | null) {
  try {
    if (invokeFn) state = await invokeFn(cmd, args);
    else {
      const out = demo();
      if (out === null) { toast = "Nothing to do there."; render(); return; }
      demoMd = out; state = demoState(current.slug);
    }
    toast = "";
  } catch (e) { toast = String(e); }
  render();
}

async function copyText(text: string) {
  try { await navigator.clipboard.writeText(text); }
  catch {
    const ta = document.createElement("textarea");
    ta.value = text; document.body.appendChild(ta); ta.select();
    document.execCommand("copy"); ta.remove();
  }
  toast = "Copied."; render();
}

async function showPreview(kind: "tab" | "shared", name: string) {
  const location = kind === "tab" ? fileTab : sharedFolder;
  previewCtx = { kind, location, name };
  previewMode = isMarkdownName(name) ? "render" : "source";
  try {
    preview = invokeFn
      ? await invokeFn(kind === "tab" ? "preview_tab_file" : "preview_shared_file",
          kind === "tab" ? { slug: current.slug, tab: fileTab, name, subdir: fileSubdir }
                         : { slug: current.slug, folder: sharedFolder, name })
      : { title: name, text: demoText[name] ?? "", path: `demo://${location}/${name}`,
          editable: isTextName(name), image: null,
          note: demoText[name] ? "" : "Binary file — no text preview." };
  } catch (e) { preview = { title: name, text: "", note: String(e), path: "", editable: false }; }
  previewJustOpened = true;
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
  if (!preview) return;
  const editorText = document.querySelector<HTMLTextAreaElement>("#editor")?.value ?? null;
  if (confirmUnsaved && hasUnsavedEdits(previewMode, editorText, preview.text)
      && !window.confirm("Discard unsaved edits?")) return;
  preview = null; previewCtx = null; previewMode = "source";
  render();
}

function setPreviewLayout(layout: PreviewLayout) {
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

async function moveShared(name: string, dest: SharedFolder, confirm = true, record = true) {
  if (confirm && !window.confirm(`Move ${name}\n${sharedFolder} → ${dest}?`)) return;
  const from = sharedFolder;
  try {
    if (invokeFn) sharedFiles = await invokeFn("move_shared", { slug: current.slug, folder: from, name, dest });
    else { demoMove("shared", from, dest, name); sharedFiles = demoShared[from]; }
    preview = null; previewCtx = null;
    if (record) lastUndo = { label: `Moved ${name} → ${dest}.`, undo: { type: "move-shared", name, from, to: dest } };
    toast = `Moved ${name} → ${dest}.`;
  } catch (e) { toast = String(e); }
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
    toast = `Moved ${name} → ${destTab}.`;
  } catch (e) { toast = String(e); }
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
    toast = `Renamed ${name} → ${newName}.`;
  } catch (e) { toast = String(e); }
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
    toast = lastUndo.label;
  } catch (e) { toast = String(e); }
  render();
}

async function executeUndo() {
  if (!lastUndo) return;
  const u = lastUndo.undo; lastUndo = null;
  try {
    if (u.type === "move-shared") { sharedFolder = u.to; await moveShared(u.name, u.from, false, false); sharedFolder = u.from; await loadShared(); }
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
      toast = `Restored ${u.name}.`; render();
    }
    if (!toast.startsWith("Restored")) toast = "Undone.";
  } catch (e) { toast = String(e); }
  render();
}

async function copyContents(kind: "tab" | "shared", name: string) {
  try {
    const text = invokeFn
      ? await invokeFn("file_contents", { slug: current.slug, kind,
          location: kind === "tab" ? fileTab : sharedFolder, name, subdir: kind === "tab" ? fileSubdir : "" })
      : (demoText[name] ?? (() => { throw `${name} is not text.`; })());
    await copyText(text);
  } catch (e) { toast = String(e); render(); }
}

async function copyPath(kind: "tab" | "shared", name: string) {
  try {
    const path = invokeFn
      ? await invokeFn("file_path", { slug: current.slug, kind,
          location: kind === "tab" ? fileTab : sharedFolder, name, subdir: kind === "tab" ? fileSubdir : "" })
      : `demo://${kind === "tab" ? fileTab : sharedFolder}/${name}`;
    await copyText(path);
  } catch (e) { toast = String(e); render(); }
}

function fileRows(files: FileEntry[], kind: "tab" | "shared"): string {
  if (!files.length) return `<ul class="rows"><li class="muted">Empty.</li></ul>`;
  return `<ul class="rows">${files.map((f) => `
    <li tabindex="0" class="fileRow${previewCtx?.kind === kind && previewCtx.name === f.name ? " selected" : ""}" ${!f.is_dir && !(kind === "tab" && fileSubdir) ? `draggable="true" data-drag="${esc(f.name)}" data-drag-kind="${kind}"` : ""}
        data-ctx-kind="${kind}" data-ctx-name="${esc(f.name)}" data-ctx-size="${f.size}" data-ctx-dir="${f.is_dir}">
      ${kind === "tab" && thumbs[f.name] ? `<img class="thumb" src="${thumbs[f.name]}" alt="" />` : ""}
      <button class="linkBtn" ${f.is_dir && kind === "tab" ? `data-open-dir="${esc(f.name)}"` : `data-preview-kind="${kind}" data-preview-name="${esc(f.name)}"`}>${f.is_dir ? "▸" : "·"} ${esc(f.name)}</button>
      <span class="muted">${f.is_dir ? "folder" : formatSize(f.size)}</span>
      ${kind === "shared" && !f.is_dir
        ? sharedMoveTargets(sharedFolder).map((d) =>
            `<button class="mini" data-move-name="${esc(f.name)}" data-move-dest="${d}" title="Move to ${d}">→ ${d}</button>`).join("")
        : ""}
    </li>`).join("")}</ul>`;
}

function layoutToggleHtml(): string {
  const btn = (l: PreviewLayout, label: string) =>
    `<button class="mini ${previewLayout === l ? "on" : ""}" data-layout="${l}" aria-pressed="${previewLayout === l}">${label}</button>`;
  return `<span class="layoutToggle" role="group" aria-label="Preview layout">${btn("modal", "Modal")}${btn("split", "Split")}</span>`;
}

function previewInnerHtml(): string {
  if (!preview || !previewCtx) return "";
  const md = isMarkdownName(previewCtx.name);
  const modeBtn = (m: typeof previewMode, label: string) =>
    `<button class="mini ${previewMode === m ? "on" : ""}" data-pmode="${m}">${label}</button>`;
  const body = preview.image
    ? `<div class="imgWrap"><img class="previewImg" src="${preview.image}" alt="${esc(preview.title)}" /></div>`
    : previewMode === "edit"
    ? `<textarea id="editor" class="editor" rows="16">${esc(preview.text)}</textarea>
       <div class="chips"><button id="saveBtn">Save (backup first)</button></div>`
    : previewMode === "render" && md
      ? `<div class="md">${renderMarkdown(preview.text)}</div>`
      : preview.text ? `<pre>${esc(preview.text)}</pre>` : "";
  return `<div class="previewHead">
      <div><div class="label">${esc(preview.title)}</div>
      ${preview.path ? `<div class="muted previewPath">${esc(preview.path)}</div>` : ""}</div>
      <div class="chips previewBtns">
        ${preview.image ? "" : `${md ? modeBtn("render", "Render") : ""}${modeBtn("source", "Source")}`}
        ${preview.editable ? modeBtn("edit", "Edit") : ""}
        ${preview.text ? `<button class="mini" id="copyAllBtn">Copy all</button>` : ""}
        ${layoutToggleHtml()}
        <button class="mini" id="closePreviewBtn" title="Close (Esc)">Close ✕</button>
      </div>
    </div>
    ${preview.note ? `<p class="status">${esc(preview.note)}</p>` : ""}${body}`;
}

/** Split mode: preview pane beside the list. Modal mode: nothing inline. */
function splitPreviewHtml(): string {
  if (!preview || previewLayout !== "split") return "";
  return `<aside class="preview previewPane" aria-label="Preview">${previewInnerHtml()}</aside>`;
}

/** Modal mode: overlay dialog, backdrop/Esc/Close dismiss. */
function modalPreviewHtml(): string {
  if (!preview || previewLayout !== "modal") return "";
  return `<div class="modalBackdrop" id="modalBackdrop">
    <div class="modalCard preview" role="dialog" aria-modal="true" aria-label="${esc(preview.title)}">
      ${previewInnerHtml()}
    </div></div>`;
}

/** Wrap list (+ optional contact sheet) and, in split mode, the preview pane. */
function listWithPreviewHtml(listHtml: string): string {
  if (!preview || previewLayout !== "split") return listHtml;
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
        `<button data-ctx="move-shared" data-dest="${d}">Move → ${d}</button>`).join("")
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

function panelHtml(keep: { search: string }): string {
  switch (uiTab) {
    case "checklist": return `
      ${state.note ? `<p class="status">${esc(state.note)}</p>` : ""}
      <p class="status">Standard folder: TODO.md ${state.todo_exists ? "✓" : "missing"} · AGENTS.md ${state.agents_exists ? "✓" : "missing"} · milestones ${state.milestones.length ? state.milestones.map((m) => m.label).join(" ") : "none"}</p>
      <ul class="rows">${state.items.map((i) => `<li tabindex="0" class="${i.done ? "doneItem" : ""}">${i.done ? "✓" : "○"} ${esc(i.text)}</li>`).join("") || "<li>No items.</li>"}</ul>`;
    case "files": return `
      <div class="chips">${state.tabs.map((t) =>
        `<button class="chip ${t.name === fileTab ? "on" : ""}" data-filetab="${esc(t.name)}" data-drop-tab="${esc(t.name)}">${esc(t.name)}${t.exists ? "" : " (missing)"}${t.readonly ? " · ro" : ""}</button>`).join("")
        || `<span class="muted">No tabs in config.</span>`}</div>
      ${fileSubdir ? `<div class="chips"><button class="chip" id="upDir">↑ Up</button><span class="muted">${esc(fileTab)} / ${esc(fileSubdir)}</span></div>` : ""}
      ${listNote ? `<p class="status">${esc(listNote)}</p>` : ""}
      <div class="chips"><span class="muted">Click a file to preview</span>${layoutToggleHtml()}</div>
      ${listWithPreviewHtml(`${contactSheetHtml()}${fileRows(tabFiles, "tab")}`)}
      <p class="status">Drag a file onto a tab chip, or right-click for move/rename/archive/trash. Moves confirm, never overwrite.</p>`;
    case "snippets": {
      const shown = searchSnippets(snippets, keep.search);
      return `
      <div class="captureRow"><input id="snipSearch" placeholder="Search snippets" value="${esc(keep.search)}" /></div>
      <ul class="rows">${shown.map((s) => `<li tabindex="0"><strong>${esc(s.title)}</strong> <span class="muted">${esc(s.project)} ${s.tags.map((t) => "#" + esc(t)).join(" ")}</span>
        <button data-copy="${s.id}">Copy</button> <button data-del="${s.id}">Delete</button>
        <div class="muted snipBody">${esc(s.body)}</div></li>`).join("") || "<li>No snippets.</li>"}</ul>
      <div class="snipForm">
        <input id="snipTitle" placeholder="Title" />
        <input id="snipTags" placeholder="tags, comma separated" />
        <textarea id="snipBody" placeholder="Snippet body" rows="3"></textarea>
        <button id="snipSave">Save snippet</button>
      </div>`;
    }
    case "agents": return state.agents_exists
      ? `<div class="chips"><button id="openAgentsBtn">Open AGENTS.md</button>${layoutToggleHtml()}</div>
         ${listWithPreviewHtml(`<ul class="rows"><li tabindex="0" class="fileRow${previewCtx?.kind === "agents" ? " selected" : ""}">
           <button class="linkBtn" id="openAgentsRow">· AGENTS.md</button><span class="muted">assistant scope</span></li></ul>`)}`
      : `<p class="status">No AGENTS.md in project root.</p>`;
    case "shared": return `
      <div class="chips">${SHARED_FOLDERS.map((f) =>
        `<button class="chip ${f === sharedFolder ? "on" : ""}" data-shared="${f}" data-drop="${f}">${f}</button>`).join("")}
        <span class="muted">${esc(state.shared_root ?? "no [shared] root in config")}</span></div>
      ${listNote ? `<p class="status">${esc(listNote)}</p>` : ""}
      <div class="chips"><span class="muted">Click a file to preview</span>${layoutToggleHtml()}</div>
      ${listWithPreviewHtml(fileRows(sharedFiles, "shared"))}
      <p class="status">Drag a file onto a folder chip, or use its → buttons. Moves confirm, never overwrite.</p>`;
  }
}

function render() {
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
    <strong>AIDE</strong>
    <select id="picker" aria-label="Project">
      ${projects.map((p) => `<option value="${p.slug}" ${p.slug === current.slug ? "selected" : ""}>${esc(p.name)}${p.ok ? "" : " ⚠"}</option>`).join("")}
    </select>
    <select id="milestone" aria-label="Milestone">
      <option value="" ${viewing === null ? "selected" : ""}>Current${state.current_milestone ? ` (M${state.current_milestone})` : ""}</option>
      ${state.milestones.map((m) => `<option value="${m.n}" ${viewing === m.n ? "selected" : ""}>${m.label}${m.current ? " · current" : ""}</option>`).join("")}
    </select>
    <span class="timer" id="timer" title="Session">00:00</span>
  </header>
  <section class="strip">
    <div><div class="label">NOW</div><div>Nothing running. Breathe.</div></div>
    <div class="next"><div class="label">NEXT · ${state.done}/${state.total} · ${esc(state.source_label)}${state.readonly_browse ? " · read-only browse" : ""}</div>
    <div class="nextText">${esc(state.next ?? "All clear")}</div></div>
    <div class="btns">
      <button id="doneBtn" ${!state.next || state.readonly_browse ? "disabled" : ""}>Done ✓</button>
      <button id="skipBtn" ${!state.next || state.readonly_browse ? "disabled" : ""}>Skip ↓</button>
    </div>
  </section>
  <div class="captureRow">
    <input id="capture" placeholder="Quick capture → TODO.md (Enter)" value="${esc(keep.capture)}" />
    <button id="captureBtn">Capture</button>
  </div>
  ${toast ? `<p class="status">${esc(toast)}${lastUndo ? ` <button class="mini" id="undoBtn">Undo</button>` : ""}</p>` : ""}
  ${current.errors.length ? `<p class="err">${current.errors.map(esc).join("<br>")}</p>` : ""}
  ${current.warnings.length ? `<p class="warn">${current.warnings.map(esc).join("<br>")}</p>` : ""}
  <nav class="tabs" role="tablist">
    ${tabBtn("checklist", "Checklist", `${state.done}/${state.total}`)}
    ${tabBtn("files", "Files")}
    ${tabBtn("snippets", "Snippets", String(snippets.length))}
    ${tabBtn("agents", "AGENTS")}
    ${tabBtn("shared", "Shared")}
  </nav>
  </div>
  <main class="panel">${panelHtml(keep)}</main>${modalPreviewHtml()}${ctxMenuHtml()}`;
  tick();
  if (keep.editor !== null) {
    const ed = document.querySelector<HTMLTextAreaElement>("#editor");
    if (ed) ed.value = keep.editor;
  }
  if (previewJustOpened) {
    previewJustOpened = false;
    document.querySelector<HTMLButtonElement>("#closePreviewBtn")?.focus();
  }
  document.querySelector<HTMLSelectElement>("#picker")!.onchange = (e) => {
    current = projects.find((p) => p.slug === (e.target as HTMLSelectElement).value) ?? current;
    viewing = null; preview = null; previewCtx = null; fileSubdir = "";
    refresh().then(() => { if (uiTab === "files") loadTabFiles(); if (uiTab === "shared") loadShared(); });
  };
  document.querySelector<HTMLSelectElement>("#milestone")!.onchange = (e) => {
    const v = (e.target as HTMLSelectElement).value;
    viewing = v === "" ? null : parseInt(v, 10); refresh();
  };
  document.querySelector<HTMLButtonElement>("#doneBtn")!.onclick = () =>
    act("checklist_done", { slug: current.slug, milestone: viewing }, () => applyDone(demoMd));
  document.querySelector<HTMLButtonElement>("#skipBtn")!.onclick = () =>
    act("checklist_skip", { slug: current.slug, milestone: viewing }, () => applySkip(demoMd));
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
    b.onclick = () => { fileTab = b.dataset.filetab!; fileSubdir = ""; loadTabFiles(); });
  app.querySelectorAll<HTMLButtonElement>("[data-shared]").forEach((b) =>
    b.onclick = () => { sharedFolder = b.dataset.shared as SharedFolder; loadShared(); });
  app.querySelectorAll<HTMLButtonElement>("[data-open-dir]").forEach((b) =>
    b.onclick = () => { fileSubdir = joinSubdir(fileSubdir, b.dataset.openDir!); loadTabFiles(); });
  const upDir = document.querySelector<HTMLButtonElement>("#upDir");
  if (upDir) upDir.onclick = () => { fileSubdir = parentSubdir(fileSubdir); loadTabFiles(); };
  app.querySelectorAll<HTMLButtonElement>("[data-preview-name]").forEach((b) =>
    b.onclick = () => showPreview(b.dataset.previewKind as "tab" | "shared", b.dataset.previewName!));
  app.querySelectorAll<HTMLButtonElement>("[data-move-name]").forEach((b) =>
    b.onclick = () => moveShared(b.dataset.moveName!, b.dataset.moveDest as SharedFolder));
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
  dropWire("[data-drop-tab]", (name, dest) => { if (dest !== fileTab) moveTabFile(name, dest); }, "tab");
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
        toast = `${name} · ${isDir ? "folder" : formatSize(size)} · ${kind === "tab" ? fileTab : sharedFolder}`;
        render(); break;
    }
  });
  const undoBtn = document.querySelector<HTMLButtonElement>("#undoBtn");
  if (undoBtn) undoBtn.onclick = () => executeUndo();
  app.querySelectorAll<HTMLButtonElement>("[data-pmode]").forEach((b) =>
    b.onclick = () => { previewMode = b.dataset.pmode as typeof previewMode; render(); });
  const copyAll = document.querySelector<HTMLButtonElement>("#copyAllBtn");
  if (copyAll && previewCtx) copyAll.onclick = () =>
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
  const openAgentsRow = document.querySelector<HTMLButtonElement>("#openAgentsRow");
  if (openAgentsRow) openAgentsRow.onclick = () => showAgentsPreview();
  const saveBtn = document.querySelector<HTMLButtonElement>("#saveBtn");
  if (saveBtn && previewCtx) saveBtn.onclick = async () => {
    const text = document.querySelector<HTMLTextAreaElement>("#editor")!.value;
    const ctx = previewCtx!;
    try {
      if (invokeFn) preview = await invokeFn("save_file",
        { slug: current.slug, kind: ctx.kind, location: ctx.location, name: ctx.name, text, subdir: ctx.kind === "tab" ? fileSubdir : "" });
      else {
        demoText[ctx.name] = text;
        preview = { ...preview!, text };
      }
      previewMode = isMarkdownName(ctx.name) ? "render" : "source";
      toast = `Saved ${ctx.name} (backup written).`;
    } catch (e) { toast = String(e); }
    render();
  };
  const search = document.querySelector<HTMLInputElement>("#snipSearch");
  if (search) search.oninput = () => { const v = search.value; render();
    const el = document.querySelector<HTMLInputElement>("#snipSearch")!;
    el.focus(); el.setSelectionRange(v.length, v.length); };
  app.querySelectorAll<HTMLButtonElement>("[data-copy]").forEach((b) => b.onclick = () => {
    const s = snippets.find((x) => x.id === b.dataset.copy);
    if (s) copyText(s.body);
  });
  app.querySelectorAll<HTMLButtonElement>("[data-del]").forEach((b) => b.onclick = async () => {
    try {
      snippets = invokeFn ? await invokeFn("snippets_delete", { id: b.dataset.del })
        : snippets.filter((x) => x.id !== b.dataset.del);
    } catch (e) { toast = String(e); }
    render();
  });
  const save = document.querySelector<HTMLButtonElement>("#snipSave");
  if (save) save.onclick = async () => {
    const title = document.querySelector<HTMLInputElement>("#snipTitle")!.value;
    const body = document.querySelector<HTMLTextAreaElement>("#snipBody")!.value;
    const tags = parseTags(document.querySelector<HTMLInputElement>("#snipTags")!.value);
    try {
      if (invokeFn) snippets = await invokeFn("snippets_save", { title, body, tags, project: current.slug });
      else {
        if (!title.trim() || !body.trim()) throw "Snippet needs a title and body.";
        snippets = [{ id: `s${Date.now()}`, title: title.trim(), body, tags, project: current.slug }, ...snippets];
      }
      toast = "Snippet saved.";
    } catch (e) { toast = String(e); }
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
  if (shouldClosePreview(e.key, !!preview)) { e.preventDefault(); closePreview(); }
});
document.addEventListener("click", (e) => {
  if (ctxMenu && !(e.target as HTMLElement).closest(".ctxMenu")) { ctxMenu = null; render(); }
});
render();
setInterval(tick, 1000);
init();
