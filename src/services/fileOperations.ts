import { undoFailure } from "../lib/undo";
import { ask, showError } from "../components/dom";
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
  const from = ui.sharedFolder, project = ui.current.slug;
  if (confirm) {
    const verb = from === dest + "/read" ? "Mark as unread" : moveLabel(dest);
    if (!(await ask(verb + "?", name + "\n" + from + " → " + dest, verb))) return;
    if (project !== ui.current.slug || from !== ui.sharedFolder) return;
  }
  let ids: string[] | undefined;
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
      ui.sharedFiles = entries.files;
      ids = entries.ids;
      void syncMail();
    }
    else { demoMove("shared", from, dest, name); ui.sharedFiles = demoShared[from]; }
    ui.preview = null; ui.previewCtx = null;
    ui.loading = "";
    if (record) ui.lastUndo = { ids, label: `Moved ${name} → ${dest}.`, undo: { type: "move-shared", name, from, to: dest, attachments } };
    setToast(`Moved ${name} → ${dest}.`, "success");
  } catch (e) { setToast(String(e), "error"); }
  render();
}

export async function moveTabFile(name: string, destTab: string) {
  const from = ui.fileTab, subdir = ui.fileSubdir, slug = ui.current.slug;
  const readonly = ui.project.tabs.find(t => (t.name === from || t.name === destTab) && t.readonly);
  if (readonly) { setToast(readonly.name + " is read-only.", "error"); render(); return; }
  if (dirtyPreview()) { setToast("Save or discard the draft before moving files.", "error"); render(); return; }
  if (!(await ask("Move file?", name + "\n" + [from, subdir].filter(Boolean).join("/") + " → " + destTab, "Move"))) return;
  if (slug !== ui.current.slug || from !== ui.fileTab || subdir !== ui.fileSubdir) return;
  let ids: string[] | undefined;
  try {
    if (ui.invokeFn) {
      const files = await ui.invokeFn("move_tab_file", {slug, tab:from, name, destTab, subdir});
      if (slug !== ui.current.slug) return;
      if (ui.fileTab === from && ui.fileSubdir === subdir) ui.tabFiles = files.files;
      ids = files.ids;
    } else { demoMove("tab", from, destTab, name); ui.tabFiles = demoTabFiles[from]; }
    ui.preview = null; ui.previewCtx = null;
    const label = `Moved ${name} → ${destTab}.`;
    ui.lastUndo = { ids, label, undo: { type: "move-tab", name, from, to: destTab, subdir } };
    setToast(label, "success");
  } catch (e) { setToast(String(e), "error"); }
  render();
}

export async function renameFile(kind: "tab" | "shared", name: string, newName: string, record = true) {
  const location = kind === "tab" ? ui.fileTab : ui.sharedFolder;
  let ids: string[] | undefined;
  try {
    if (ui.invokeFn) {
      const result = await ui.invokeFn("rename_file", { slug: ui.current.slug, kind, location, name, newName });
      ids = result.ids;
      setFiles(kind, result.files);
    }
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
    if (record) ui.lastUndo = { ids, label: `Renamed ${name} → ${newName}.`,
      undo: { type: "rename", kind, location, from: name, to: newName } };
    setToast(`Renamed ${name} → ${newName}.`, "success");
  } catch (e) { if (!record) throw e; await showError("Rename failed", name + " → " + newName + "\n" + String(e)); }
  render();
}

export async function archiveFile(kind: "tab" | "shared", name: string, bucket: "archive" | "trash") {
  const location = kind === "tab" ? ui.fileTab : ui.sharedFolder;
  const slug = ui.current.slug;
  const verb = bucket === "trash" ? "Trash" : "Archive";
  if (!(await ask(verb + " file?", location + "/" + name + "\nYou can restore it with Undo.", verb, bucket === "trash"))) return;
  if (slug !== ui.current.slug || location !== (kind === "tab" ? ui.fileTab : ui.sharedFolder)) return;
  try {
    let stored: string;
    let ids: string[] | undefined;
    if (ui.invokeFn) {
      const r = await ui.invokeFn("archive_file", { slug: ui.current.slug, kind, location, name, bucket });
      setFiles(kind, r.files); stored = r.stored_name; ids = r.ids;
    } else {
      const list = demoList(kind, location);
      const i = list.findIndex((f) => f.name === name);
      if (i < 0) throw `${name} no longer there.`;
      stored = `${Date.now()}-${name}`;
      demoStored[stored] = list.splice(i, 1)[0];
      setFiles(kind, list);
    }
    ui.preview = null; ui.previewCtx = null;
    ui.lastUndo = { ids, label: `${bucket === "trash" ? "Trashed" : "Archived"} ${name}.`,
      undo: { type: "stored", kind, location, name, bucket, stored } };
    setToast(ui.lastUndo.label, "success");
  } catch (e) { setToast(String(e), "error"); }
  render();
}

export async function executeUndo() {
  if (!ui.lastUndo) return;
  if (dirtyPreview()) {
    setToast("Save or discard the draft before Undo.", "error"); render(); return;
  }
  const previous = ui.lastUndo, u = previous.undo;
  const slug = ui.current.slug;
  ui.lastUndo = null;
  let committed = false;
  try {
    if (u.type === "move-shared") {
      // Do not call the interactive helper: it handles its own errors.
      if (ui.invokeFn) await ui.invokeFn("move_shared", {
        undoIds: previous.ids ?? [], slug, folder: u.to, dest: u.from, name: u.name, attachments: u.attachments ?? []
      });
      else demoMove("shared", u.to, u.from, u.name);
    } else if (u.type === "copy-tab") {
      if (!ui.invokeFn || slug !== u.slug) throw new Error("Copy Undo expired.");
      await ui.invokeFn("undo_tab_copy", {slug, id: u.id});
    } else if (u.type === "move-tab") {
      if (ui.invokeFn) await ui.invokeFn("move_tab_file", {
        undoIds: previous.ids ?? [], slug, tab: u.to, name: u.name, destTab: u.from, destSubdir: u.subdir
      });
      else demoMove("tab", u.to, u.from, u.name);
    } else if (u.type === "rename") {
      if (ui.invokeFn) await ui.invokeFn("rename_file", {
        undoIds: previous.ids ?? [], slug, kind: u.kind, location: u.location, name: u.to, newName: u.from
      });
      else {
        const list = demoList(u.kind, u.location);
        const entry = list.find(f => f.name === u.to);
        if (!entry || list.some(f => f.name === u.from)) throw new Error("Cannot restore the original name.");
        entry.name = u.from;
        if (demoText[u.to] !== undefined) { demoText[u.from] = demoText[u.to]; delete demoText[u.to]; }
      }
    } else {
      if (ui.invokeFn) await ui.invokeFn("restore_file", {
        undoIds: previous.ids ?? [], slug, kind: u.kind, location: u.location, name: u.name, bucket: u.bucket, storedName: u.stored
      });
      else {
        const list = demoList(u.kind, u.location);
        const file = demoStored[u.stored];
        if (!file || list.some(f => f.name === u.name)) throw new Error("Cannot restore the original file.");
        list.push(file);
        delete demoStored[u.stored];
      }
    }
    committed = true;
    if (slug !== ui.current.slug) return;
    if (u.type === "move-tab") { ui.fileTab = u.from; ui.fileSubdir = u.subdir; }
    if (u.type === "move-shared") ui.sharedFolder = u.from;
    if (ui.tab === "files") await loadTabFiles();
    else if (ui.tab === "shared") await loadShared();
    if (slug !== ui.current.slug) return;
    if ((ui.tab === "files" || ui.tab === "shared") && ui.listNote) throw new Error(ui.listNote);
    setToast(u.type === "stored" ? "Restored " + u.name + "." :
      u.type === "copy-tab" ? "Copy undone. Copies moved to Trash." : "Undone.", "success");
  } catch (error) {
    if (slug !== ui.current.slug) return;
    const failure = undoFailure(error);
    if (!committed && failure.retry && !ui.lastUndo) ui.lastUndo = previous;
    setToast((committed ? "Undo completed. Refresh failed: " : "") + failure.message, "error");
  }
  render();
}
