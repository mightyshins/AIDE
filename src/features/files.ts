import { app, esc } from "../components/dom";
import { fileRows } from "../components/fileRows";
import { allowPreviewChange, listWithPreviewHtml } from "../components/preview";
import { ui } from "../core/state";
import { outgoingWorkspace } from "./shared";
import { receiveFiles } from "../handoff";
import { joinSubdir, parentSubdir, type SharedFolder } from "../lib/files";
import { bookmarks } from "../services/bookmarks";
import { moveShared, moveTabFile } from "../services/fileOperations";
import { loadTabFiles } from "../services/listings";

function fileTools() {
  const parts=ui.fileSubdir.split("/").filter(Boolean);
  return `<div class="chips docTools">
    ${[ui.fileTab,...parts].map((part,i)=>`<button class="chip" data-crumb="${i}">${esc(part)}</button>`).join(" / ")}
    <input id="folderQuery" type="search" placeholder="Search this folder" aria-label="Search this folder" value="${esc(ui.folderQuery)}">
    ${["Pinned","Recent"].map(group=>`<button data-shelf="${group}">${group} (${bookmarks(group).length})</button>`).join("")}
    </div>`;
}

function filteredFiles() {
  return ui.tabFiles.filter(f=>f.name.toLowerCase().includes(ui.folderQuery.toLowerCase()));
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

export function bindFiles(fileScroll: number) {
  app.querySelectorAll<HTMLButtonElement>("[data-filetab]").forEach((b) =>
    b.onclick = () => { if (!allowPreviewChange()) return; ui.folderQuery=""; ui.fileTab = b.dataset.filetab!; ui.fileSubdir = ""; loadTabFiles(); });
  app.querySelectorAll<HTMLButtonElement>("[data-open-dir]").forEach((b) =>
    b.onclick = () => { if (!allowPreviewChange()) return; ui.folderQuery=""; ui.fileSubdir = joinSubdir(ui.fileSubdir, b.dataset.openDir!); loadTabFiles(); });
  const upDir = document.querySelector<HTMLButtonElement>("#upDir");
  if (upDir) upDir.onclick = () => { if (!allowPreviewChange()) return; ui.folderQuery=""; ui.fileSubdir = parentSubdir(ui.fileSubdir); loadTabFiles(); };
  const fileList = app.querySelector<HTMLElement>(".fileBrowser .splitList");
  if (fileList) fileList.scrollTop = fileScroll;
  const sharedTab = app.querySelector<HTMLElement>("[data-uitab=shared]");
  if (sharedTab && ui.tab === "files") {
    sharedTab.ondragover = e => { e.preventDefault(); sharedTab.classList.add("dragOver"); };
    sharedTab.ondragleave = () => sharedTab.classList.remove("dragOver");
    sharedTab.ondrop = e => {
      e.preventDefault(); sharedTab.classList.remove("dragOver");
      try {
        const item = JSON.parse(e.dataTransfer?.getData("text/plain") ?? "{}");
        if (item.kind === "tab" && item.name)
          void receiveFiles(outgoingWorkspace(), [{ name: item.name, tab: ui.fileTab, source: item.name, subdir: ui.fileSubdir }]);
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
  dropWire("[data-drop]", (name, dest) => { if (dest !== ui.sharedFolder) moveShared(name, dest as SharedFolder); }, "shared");
  dropWire("[data-drop-tab]", (name, dest) => { if (!ui.fileSubdir && dest !== ui.fileTab) moveTabFile(name, dest); }, "tab");
}
