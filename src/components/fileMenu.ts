import { app, createDialog, esc } from "./dom";
import { setToast } from "./notifications";
import { render } from "../core/render";
import { ui } from "../core/state";
import { formatSize, isImageName, moveLabel, sharedMoveTargets, stripTxtMarker, tabMoveTargets, type SharedFolder } from "../lib/files";
import { copyContents, copyPath, copyText } from "../services/clipboard";
import { archiveFile, executeUndo, moveShared, moveTabFile, renameFile } from "../services/fileOperations";

export function ctxMenuHtml(): string {
  if (!ui.ctxMenu) return "";
  const { kind, name } = ui.ctxMenu;
  const stripped = stripTxtMarker(name);
  const inSubdir = kind === "tab" && !!ui.fileSubdir;
  const moves = inSubdir ? "" : kind === "shared"
    ? sharedMoveTargets(ui.sharedFolder).map((d) =>
        `<button data-ctx="move-shared" data-dest="${d}">${moveLabel(d)}</button>`).join("")
    : tabMoveTargets(ui.project.tabs, ui.fileTab).map((t) =>
        `<button data-ctx="move-tab" data-dest="${esc(t.name)}">Move → ${esc(t.name)}</button>`).join("");
  return `<div class="ctxMenu" style="left:${ui.ctxMenu.x}px;top:${ui.ctxMenu.y}px" role="menu">
    <button data-ctx="copy-path">Copy path</button>
    <button data-ctx="copy-name">Copy name</button>
    ${!ui.ctxMenu.isDir && !isImageName(name) ? `<button data-ctx="copy-contents">Copy contents</button>` : ""}
    ${moves}
    ${inSubdir ? "" : `<button data-ctx="rename">Rename…</button>
    ${stripped ? `<button data-ctx="strip">Strip .txt → ${esc(stripped)}</button>` : ""}
    <button data-ctx="archive">Archive</button>
    <button data-ctx="trash">Trash</button>`}
    <button data-ctx="props">Properties</button>
  </div>`;
}

export function bindFileMenu() {
  const undoBtn = app.querySelector<HTMLButtonElement>("#undoBtn");
  if (undoBtn) undoBtn.onclick = () => executeUndo();
  // Context menu on file rows.
  app.querySelectorAll<HTMLElement>("[data-ctx-name]").forEach((el) => {
    el.oncontextmenu = (e) => {
      e.preventDefault();
      ui.ctxMenu = { x: e.clientX, y: e.clientY, kind: el.dataset.ctxKind as "tab" | "shared",
        name: el.dataset.ctxName!, size: Number(el.dataset.ctxSize ?? 0),
        isDir: el.dataset.ctxDir === "true" };
      render();
    };
  });
  app.querySelectorAll<HTMLButtonElement>("[data-ctx]").forEach((b) => b.onclick = () => {
    if (!ui.ctxMenu) return;
    const { kind, name, size, isDir } = ui.ctxMenu; ui.ctxMenu = null;
    switch (b.dataset.ctx) {
      case "copy-path": copyPath(kind, name); break;
      case "copy-name": copyText(name); break;
      case "copy-contents": copyContents(kind, name); break;
      case "move-shared": moveShared(name, b.dataset.dest as SharedFolder); break;
      case "move-tab": moveTabFile(name, b.dataset.dest!); break;
      case "rename": {
        const dialog = createDialog("handoff");
        dialog.innerHTML = `<form><h2>Rename file</h2>
          <label>New name<input required autofocus value="${esc(name)}"></label>
          <output role="alert"></output><div class="handoffFoot">
          <button type="button">Cancel</button><button type="submit" class="mini on">Rename</button></div></form>`;
        document.body.append(dialog);
        const input = dialog.querySelector("input")!;
        dialog.querySelector("button")!.onclick = () => dialog.close();
        dialog.querySelector("form")!.onsubmit = event => {
          event.preventDefault();
          const next = input.value.trim();
          const files = kind === "tab" ? ui.tabFiles : ui.sharedFiles;
          if (!next || files.some(f => f.name.toLowerCase() === next.toLowerCase())) {
            dialog.querySelector("output")!.textContent = next ? next + " already exists. Choose another name." : "Enter a name.";
            input.select();
            return;
          }
          dialog.close();
          void renameFile(kind, name, next);
        };
        render();
        dialog.showModal();
        input.select();
        break;
      }
      case "strip": { const nn = stripTxtMarker(name); if (nn) renameFile(kind, name, nn); break; }
      case "archive": archiveFile(kind, name, "archive"); break;
      case "trash": archiveFile(kind, name, "trash"); break;
      case "props":
        setToast(`${name} · ${isDir ? "folder" : formatSize(size)} · ${kind === "tab" ? ui.fileTab : ui.sharedFolder}`, "success");
        render(); break;
    }
  });
}
