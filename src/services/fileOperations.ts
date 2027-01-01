import { createDialog, esc } from "../components/dom";
import { syncMail } from "../components/mail";
import { setToast } from "../components/notifications";
import { dirtyPreview } from "../components/preview";
import { render } from "../core/render";
import { demoShared, demoStored, demoTabFiles, demoText, ui } from "../core/state";
import { type FileEntry } from "../core/types";
import { moveLabel, sharedMoveTargets, type SharedFolder } from "../lib/files";
import { isMarkdownName } from "../lib/markdown";
import { loadShared, loadTabFiles } from "./listings";

function setFiles(kind: "tab" | "shared", files: FileEntry[]) {
  if (kind === "tab") ui.tabFiles = files; else ui.sharedFiles = files;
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
  const dialog = createDialog("handoff");
  dialog.innerHTML = `<form method="dialog"><h2>Move attachments to Read too?</h2>
    <ul class="rows">${files.map(f => `<li>${esc(f)}</li>`).join("")}</ul>
    <div class="handoffFoot"><button value="cancel">Cancel</button><button value="brief">Brief only</button>
    <button value="all" class="mini on">Move together</button></div></form>`;
  document.body.append(dialog);
  dialog.showModal();
  return new Promise<string>(resolve => {
    dialog.onclose = () => { resolve(dialog.returnValue === "cancel" ? "" : dialog.returnValue); };
  });
}

export async function moveShared(name: string, dest: SharedFolder, confirm = true, record = true, attachments: string[] = []) {
  if (ui.preview && dirtyPreview() && ui.previewCtx?.name === name) {
    setToast("Save or discard the draft before moving this file.", "error"); render(); return;
  }
  if (record && !sharedMoveTargets(ui.sharedFolder).includes(dest)) {
    setToast("Choose a valid destination for this folder.", "error"); render(); return;
  }
  if (confirm && dest === "approved") {
    const slug = ui.current.slug, folder = ui.sharedFolder;
    const dialog = createDialog("handoff");
    dialog.setAttribute("aria-labelledby", "approvalHeading");
    dialog.innerHTML = `<form method="dialog"><h2 id="approvalHeading">Confirm approval</h2>
      <p>Approve <strong>${esc(name)}</strong> and move it to Approved?</p>
      <div class="handoffFoot"><button value="cancel" autofocus>Cancel</button>
        <button value="approve" class="mini on">Approve</button></div></form>`;
    document.body.append(dialog);
    const approved = await new Promise<boolean>(resolve => {
      dialog.onclose = () => { resolve(dialog.returnValue === "approve"); };
      dialog.showModal();
    });
    if (!approved || ui.current.slug !== slug || ui.sharedFolder !== folder) return;
  } else if (confirm && !window.confirm(`${moveLabel(dest)}: ${name}\n${ui.sharedFolder} → ${dest}?`)) return;
  const from = ui.sharedFolder;
  try {
    if (ui.invokeFn) {
      const slug = ui.current.slug;
      if (record && isMarkdownName(name) && dest === from + "/read") {
        const refs = await ui.invokeFn("handoff_references", { slug, folder: from, name }) as string[];
        if (ui.current.slug !== slug || ui.sharedFolder !== from) return;
        if (refs.length) {
          const choice = await askMoveAttachments(refs);
          if (!choice || ui.current.slug !== slug || ui.sharedFolder !== from) return;
          if (choice === "all") attachments = refs;
        }
      }
      const entries = await ui.invokeFn("move_shared", { slug, folder: from, name, dest, attachments });
      if (slug !== ui.current.slug || from !== ui.sharedFolder) return;
      ui.sharedFiles = entries;
      void syncMail();
    }
    else { demoMove("shared", from, dest, name); ui.sharedFiles = demoShared[from]; }
    ui.preview = null; ui.previewCtx = null;
    ui.loading = "";
    if (record) ui.lastUndo = { label: `Moved ${name} → ${dest}.`, undo: { type: "move-shared", name, from, to: dest, attachments } };
    setToast(`Moved ${name} → ${dest}.`, "success");
  } catch (e) { setToast(String(e), "error"); }
  render();
}

export async function moveTabFile(name: string, destTab: string) {
  const from = ui.fileTab, subdir = ui.fileSubdir, slug = ui.current.slug;
  const readonly = ui.project.tabs.find(t => (t.name === from || t.name === destTab) && t.readonly);
  if (readonly) { setToast(readonly.name + " is read-only.", "error"); render(); return; }
  if (dirtyPreview()) { setToast("Save or discard the draft before moving files.", "error"); render(); return; }
  {
    const dialog = createDialog("handoff");
    dialog.innerHTML = `<form method="dialog"><h2>Move ${esc(name)}?</h2>
      <p>${esc([from,subdir].filter(Boolean).join("/"))} → ${esc(destTab)}</p>
      <div class="handoffFoot"><button value="cancel" autofocus>Cancel</button>
      <button value="move" class="mini on">Move</button></div></form>`;
    document.body.append(dialog);
    dialog.showModal();
    await new Promise<void>(resolve => dialog.onclose = () => resolve());
    if (dialog.returnValue !== "move" || slug !== ui.current.slug || from !== ui.fileTab || subdir !== ui.fileSubdir) return;
  }
  try {
    if (ui.invokeFn) {
      const files = await ui.invokeFn("move_tab_file", {slug, tab:from, name, destTab, subdir});
      if (slug !== ui.current.slug) return;
      if (ui.fileTab === from && ui.fileSubdir === subdir) ui.tabFiles = files;
    } else { demoMove("tab", from, destTab, name); ui.tabFiles = demoTabFiles[from]; }
    ui.preview = null; ui.previewCtx = null;
    const label = `Moved ${name} → ${destTab}.`;
    ui.lastUndo = { label, undo: { type: "move-tab", name, from, to: destTab, subdir } };
    setToast(label, "success");
  } catch (e) { setToast(String(e), "error"); }
  render();
}

export async function renameFile(kind: "tab" | "shared", name: string, newName: string, record = true) {
  const location = kind === "tab" ? ui.fileTab : ui.sharedFolder;
  try {
    if (ui.invokeFn) setFiles(kind, await ui.invokeFn("rename_file",
      { slug: ui.current.slug, kind, location, name, newName }));
    else {
      const list = demoList(kind, location);
      if (list.some((f) => f.name === newName)) throw `${newName} already exists — not overwriting.`;
      const f = list.find((x) => x.name === name);
      if (!f) throw `${name} no longer there.`;
      f.name = newName;
      if (demoText[name] !== undefined) { demoText[newName] = demoText[name]; delete demoText[name]; }
      setFiles(kind, list);
    }
    ui.preview = null; ui.previewCtx = null;
    if (record) ui.lastUndo = { label: `Renamed ${name} → ${newName}.`,
      undo: { type: "rename", kind, location, from: name, to: newName } };
    setToast(`Renamed ${name} → ${newName}.`, "success");
  } catch (e) { setToast(String(e), "error"); }
  render();
}

export async function archiveFile(kind: "tab" | "shared", name: string, bucket: "archive" | "trash") {
  if (!window.confirm(`${bucket === "trash" ? "Trash" : "Archive"} ${name}? Recoverable via Undo.`)) return;
  const location = kind === "tab" ? ui.fileTab : ui.sharedFolder;
  try {
    let stored: string;
    if (ui.invokeFn) {
      const r = await ui.invokeFn("archive_file", { slug: ui.current.slug, kind, location, name, bucket });
      setFiles(kind, r.files); stored = r.stored_name;
    } else {
      const list = demoList(kind, location);
      const i = list.findIndex((f) => f.name === name);
      if (i < 0) throw `${name} no longer there.`;
      stored = `${Date.now()}-${name}`;
      demoStored[stored] = list.splice(i, 1)[0];
      setFiles(kind, list);
    }
    ui.preview = null; ui.previewCtx = null;
    ui.lastUndo = { label: `${bucket === "trash" ? "Trashed" : "Archived"} ${name}.`,
      undo: { type: "stored", kind, location, name, bucket, stored } };
    setToast(ui.lastUndo.label, "success");
  } catch (e) { setToast(String(e), "error"); }
  render();
}

export async function executeUndo() {
  if (!ui.lastUndo) return;
  const previous = ui.lastUndo, u = previous.undo;
  if ((u.type === "copy-tab" || u.type === "move-tab") && dirtyPreview()) {
    setToast("Save or discard the draft before Undo.", "error"); render(); return;
  }
  ui.lastUndo = null;
  try {
    if (u.type === "move-shared") { ui.sharedFolder = u.to; await moveShared(u.name, u.from, false, false, u.attachments); ui.sharedFolder = u.from; await loadShared(); }
    else if (u.type === "copy-tab" || u.type === "move-tab") {
      const slug = ui.current.slug;
      try {
        if (u.type === "copy-tab") {
          if (!ui.invokeFn || slug !== u.slug) throw new Error("Copy Undo expired.");
          await ui.invokeFn("undo_tab_copy", {slug, id:u.id});
        } else {
          if (ui.invokeFn) await ui.invokeFn("move_tab_file", {
            slug, tab:u.to, name:u.name, destTab:u.from, destSubdir:u.subdir
          });
          else demoMove("tab", u.to, u.from, u.name);
          if (slug !== ui.current.slug) return;
          ui.fileTab = u.from; ui.fileSubdir = u.subdir;
        }
      } catch (error) { if (slug === ui.current.slug) ui.lastUndo = previous; throw error; }
      if (slug !== ui.current.slug) return;
      if (ui.tab === "files") await loadTabFiles();
      setToast(u.type === "copy-tab" ? "Copy undone. Copies moved to Trash." : "Move undone.", "success");
      render(); return;
    }
    else if (u.type === "rename") {
      if (u.kind === "tab") ui.fileTab = u.location; else ui.sharedFolder = u.location as SharedFolder;
      await renameFile(u.kind, u.to, u.from, false);
    } else {
      if (ui.invokeFn) setFiles(u.kind, await ui.invokeFn("restore_file",
        { slug: ui.current.slug, kind: u.kind, location: u.location, name: u.name, bucket: u.bucket, storedName: u.stored }));
      else {
        const f = demoStored[u.stored];
        if (!f) throw "Stored copy no longer there.";
        demoList(u.kind, u.location).push(f); delete demoStored[u.stored];
        setFiles(u.kind, demoList(u.kind, u.location));
      }
      setToast(`Restored ${u.name}.`, "success"); render();
    }
    if (!ui.toast?.text.startsWith("Restored")) setToast("Undone.", "success");
  } catch (e) { setToast(String(e), "error"); }
  render();
}
