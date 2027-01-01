import { esc } from "./dom";
import { linksFor, mailLabel } from "./mail";
import { activeLayout, incomingFolder, ui } from "../core/state";
import { type DocumentRef, type FileEntry } from "../core/types";
import { formatSize, moveLabel, sharedMoveTargets } from "../lib/files";
import { emptyState } from "../lib/polish";
import { bookmarks, documentRef, sameDocument } from "../services/bookmarks";

export function fileRows(files: FileEntry[], kind: "tab" | "shared"): string {
  if (kind === "shared" && !files.length && ui.sharedFolder === "outgoing") return `<ul class="rows"><li class="emptyState">No files yet. Drop files here or choose + New.</li></ul>`;
  if (!files.length) return `<ul class="rows"><li class="emptyState">${esc(emptyState(kind === "shared" ? `shared-${ui.sharedFolder}` : "files"))}</li></ul>`;
  return `<ul class="rows">${files.map((f) => `
    <li tabindex="0" class="fileRow${ui.previewCtx?.kind === kind && ui.previewCtx.name === f.name ? " selected" : ""}" ${!f.is_dir ? `draggable="true" data-drag="${esc(f.name)}" data-drag-kind="${kind}"` : ""}
        data-ctx-kind="${kind}" data-ctx-name="${esc(f.name)}" data-ctx-size="${f.size}" data-ctx-dir="${f.is_dir}">
      ${kind === "tab" && ui.thumbs[f.name] ? `<img class="thumb" src="${ui.thumbs[f.name]}" alt="" />` : ""}
      <button class="linkBtn" ${f.is_dir && kind === "tab" ? `data-open-dir="${esc(f.name)}"` : `data-preview-kind="${kind}" data-preview-name="${esc(f.name)}"`}>${kind === "tab" ? "" : f.is_dir ? "▸ " : "· "}${esc(f.name)}</button>
      ${kind === "shared" && incomingFolder() ? `<span class="muted" data-mail-state="${esc(f.name)}">${esc(mailLabel(f.name))}</span>` : ""}
      ${f.is_dir?"":documentActions(kind,f.name)}
      <span class="muted" title="${f.modified ? esc("Modified " + f.modified) : ""}">${f.is_dir ? "folder" : formatSize(f.size)}</span>
      ${kind === "shared" && activeLayout() === "modal" && !f.is_dir
        ? sharedMoveTargets(ui.sharedFolder).map((d) =>
            `<button class="mini" data-move-name="${esc(f.name)}" data-move-dest="${d}" title="Move to ${d}">${moveLabel(d)}</button>`).join("")
        : ""}
    </li>`).join("")}</ul>`;
}

function threadButtons(name:string) {
  if(incomingFolder()) return linksFor(name).map(([folder,file])=>
    `<button class="mini" data-thread="${esc(folder)}" data-message="${esc(file)}">↳ ${esc(file)}</button>`).join("");
  return Object.entries(ui.mail.replies).filter(([,links])=>links.some(([folder,file])=>folder===ui.sharedFolder && file===name))
    .map(([original])=>`<button class="mini" data-original="${esc(original)}">Original · ${esc(original)}</button>`).join("");
}

function documentActions(kind:DocumentRef["kind"],name:string) {
  const pinned=kind==="tab" && bookmarks("Pinned").some(d=>sameDocument(d,documentRef(kind,name)));
  return `<div class="docActions">
    ${kind==="tab"?`<button class="mini" data-pin-doc="${esc(name)}" aria-pressed="${pinned}" aria-label="${pinned?"Unpin":"Pin"} ${esc(name)}">${pinned?"Unpin":"Pin"}</button>`:threadButtons(name)}
    <button class="mini" data-add-doc="${esc(name)}" aria-label="Create task from ${esc(name)}">+ Task</button></div>`;
}
