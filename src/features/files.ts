import { app, esc } from "../components/dom";
import { fileRows } from "../components/fileRows";
import { allowPreviewChange, listWithPreviewHtml } from "../components/preview";
import { ui } from "../core/state";
import { outgoingWorkspace } from "./shared";
import { setToast } from "../components/notifications";
import { render } from "../core/render";
import { receiveFiles, submitFiles } from "../handoff";
import { joinSubdir, parentSubdir, type SharedFolder } from "../lib/files";
import { projectKey, writeLocal } from "../lib/resume";
import { preference } from "../services/preferences";
import { visibleBookmarks, visibleFileName } from "../services/bookmarks";
import { moveShared, moveTabFile } from "../services/fileOperations";
import { loadTabFiles } from "../services/listings";

function fileTools() {
  const parts=ui.fileSubdir.split("/").filter(Boolean);
  return `<div class="chips docTools">
    ${[ui.fileTab,...parts].map((part,i)=>`<button class="chip" data-crumb="${i}">${esc(part)}</button>`).join(" / ")}
    <input id="folderQuery" type="search" placeholder="Search this folder" aria-label="Search this folder" value="${esc(ui.folderQuery)}">
    <label><input id="showBackups" type="checkbox" ${preference("showBackups") ? "checked" : ""}> Show backups</label>
    ${["Pinned","Recent"].map(group=>`<button data-shelf="${group}">${group} (${visibleBookmarks(group).length})</button>`).join("")}
    </div>`;
}

function filteredFiles() {
  const show = preference("showBackups");
  const query = ui.folderQuery.toLowerCase();
  return ui.tabFiles.filter(f => (f.is_dir || visibleFileName(f.name, show)) && f.name.toLowerCase().includes(query));
}

function folderResults() {
  return ui.folderQuery && !filteredFiles().length ? "<p role=\"status\">No matches in this folder.</p>" : contactSheetHtml()+fileRows(filteredFiles(),"tab");
}

function contactSheetHtml(): string {
  const imgs = filteredFiles().filter((f) => !f.is_dir && ui.thumbs[f.name]);
  if (!imgs.length) return "";
  return `<div class="sheet">${imgs.map((f) => `
    <button class="sheetCell" data-preview-kind="tab" data-preview-name="${esc(f.name)}" title="${esc(f.name)}">
      <img src="${ui.thumbs[f.name]}" alt="${esc(f.name)}" /><span>${esc(f.name)}</span>
    </button>`).join("")}</div>`;
}

export function filesPanel(): string {
  return `
      <div class="fileWorkspace"><nav class="folderRail" aria-label="Project folders">
      <div class="chips">${ui.project.tabs.map((t) =>
        `<button class="chip ${t.name === ui.fileTab ? "on" : ""}" data-filetab="${esc(t.name)}" data-drop-tab="${esc(t.name)}">${esc(t.name)}${t.exists ? "" : " (missing)"}${t.readonly ? " · ro" : ""}</button>`).join("")
        || `<span class="muted">No tabs in config.</span>`}</div></nav>
      <section class="fileBrowser">
      ${ui.fileSubdir ? `<div class="chips"><button class="chip" id="upDir">↑ Up</button><span class="muted">${esc(ui.fileTab)} / ${esc(ui.fileSubdir)}</span></div>` : ""}
      ${ui.listNote ? `<p class="status">${esc(ui.listNote)}</p>` : ""}
      ${fileTools()}
      ${listWithPreviewHtml(`<div class="fileColumns"><strong>Name</strong><strong>Size</strong></div><div id="folderResults">${folderResults()}</div>`)}
      <p class="status">Drag to a folder or right-click for file actions.</p></section></div>`;
}

export async function receiveTabDrop(target: Element, files: [number, string][]) {
  const {invokeFn} = ui;
  if (!invokeFn || ui.tab !== "files") return;
  const slug = ui.current.slug;
  const chip = target.getAttribute("data-drop-tab");
  const child = target.getAttribute("data-open-dir");
  const tab = chip ?? ui.fileTab;
  const subdir = chip ? "" : child ? joinSubdir(ui.fileSubdir, child) : ui.fileSubdir;
  const folder = [tab, subdir].filter(Boolean).join("/");
  const args = {slug, tab, subdir};
  try {
    if (!tab) throw new Error("Choose a destination folder.");
    if (ui.project.tabs.find(t => t.name === tab)?.readonly) throw new Error(tab + " is read-only.");
    if (!(await allowPreviewChange())) return;
    let id = 0;
    await submitFiles({
      ...outgoingWorkspace(),
      names: async () => (await invokeFn("list_tab_files", args)).map((f:{name:string}) => f.name),
      save: async (_, attachments) => {
        if (ui.current.slug !== slug) throw new Error("Project changed. Drop again.");
        id = await invokeFn("copy_to_tab", {...args, attachments});
      }
    }, files.map(([token,name]) => ({token,name})));
    if (ui.current.slug !== slug) return;
    if (ui.tab === "files" && tab === ui.fileTab && subdir === ui.fileSubdir)
      await loadTabFiles();
    if (ui.current.slug !== slug) return;
    const label = `Copied ${files.length} to ${folder}.`;
    ui.lastUndo = {label, undo:{type:"copy-tab", id, slug}};
    setToast(label, "success");
  } catch (error) { setToast(String(error), "error"); }
  render();
}

// WebView native file drops and HTML drag events compete on Windows.
// Keep Files row moves inside the document, including the Shared shortcut.
function bindRowMove(row: HTMLElement) {
  row.draggable = false;
  row.ondragstart = e => e.preventDefault();
  row.onpointerdown = down => {
    if (down.button !== 0 || down.pointerType === "touch" || (down.target as Element).closest(".docActions")) return;
    const name = row.dataset.drag!, tab = ui.fileTab, subdir = ui.fileSubdir;
    let dragging = false, over: HTMLElement | null = null;
    const find = (e: PointerEvent) => document.elementFromPoint(e.clientX,e.clientY)
      ?.closest<HTMLElement>("[data-drop-tab],[data-uitab=shared]") ?? null;
    const move = (e: PointerEvent) => {
      if (e.pointerId !== down.pointerId) return;
      if (!dragging && Math.hypot(e.clientX-down.clientX,e.clientY-down.clientY) < 5) return;
      dragging = true;
      over?.classList.remove("dragOver");
      over = find(e);
      over?.classList.add("dragOver");
      document.body.style.cursor = over ? "move" : "grabbing";
    };
    const cancel = () => {
      window.removeEventListener("pointermove",move);
      window.removeEventListener("pointerup",up);
      window.removeEventListener("pointercancel",cancel);
      window.removeEventListener("blur",cancel);
      over?.classList.remove("dragOver");
      document.body.style.cursor = "";
    };
    const up = (e: PointerEvent) => {
      if (e.pointerId !== down.pointerId) return;
      cancel();
      if (!dragging || !row.isConnected) return;
      const target = find(e);
      if (target?.dataset.uitab === "shared")
        void receiveFiles(outgoingWorkspace(), [{name, tab, source:name, subdir}]);
      else if (target?.dataset.dropTab && target.dataset.dropTab !== tab)
        void moveTabFile(name, target.dataset.dropTab);
    };
    window.addEventListener("pointermove",move);
    window.addEventListener("pointerup",up);
    window.addEventListener("pointercancel",cancel);
    window.addEventListener("blur",cancel);
  };
}

export function bindFiles(fileScroll: number) {
  const toggle = app.querySelector<HTMLInputElement>("#showBackups");
  if (toggle) toggle.onchange = () => {
    if (!writeLocal(projectKey(ui.current.slug, "showBackups"), toggle.checked))
      setToast("Could not save the backup display preference.", "error");
    render();
    app.querySelector<HTMLInputElement>("#showBackups")?.focus({preventScroll:true});
  };
  app.querySelectorAll<HTMLButtonElement>("[data-filetab]").forEach((b) =>
    b.onclick = async () => { if (!(await allowPreviewChange())) return; ui.folderQuery=""; ui.fileTab = b.dataset.filetab!; ui.fileSubdir = ""; loadTabFiles(); });
  app.querySelectorAll<HTMLButtonElement>("[data-open-dir]").forEach((b) =>
    b.onclick = async () => { if (!(await allowPreviewChange())) return; ui.folderQuery=""; ui.fileSubdir = joinSubdir(ui.fileSubdir, b.dataset.openDir!); loadTabFiles(); });
  const upDir = document.querySelector<HTMLButtonElement>("#upDir");
  if (upDir) upDir.onclick = async () => { if (!(await allowPreviewChange())) return; ui.folderQuery=""; ui.fileSubdir = parentSubdir(ui.fileSubdir); loadTabFiles(); };
  const fileList = app.querySelector<HTMLElement>(".fileBrowser .splitList");
  if (fileList) fileList.scrollTop = fileScroll;
  // Shared keeps its existing HTML drag handlers.
  app.querySelectorAll<HTMLElement>("[data-drag]").forEach((el) => {
    if (el.dataset.dragKind === "tab") { bindRowMove(el); return; }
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
  dropWire("[data-drop]", (name, dest) => { if (dest !== ui.sharedFolder) moveShared(name, dest as SharedFolder); }, "shared");

}
