import { ask } from "./dom";
import { app, createDialog, esc } from "./dom";
import { replyControls } from "./mail";
import { setToast } from "./notifications";
import { render } from "../core/render";
import { activeLayout, demoText, ui } from "../core/state";
import { type Preview } from "../core/types";
import { isTextName, moveLabel, sharedMoveTargets } from "../lib/files";
import { isMarkdownName, renderMarkdown } from "../lib/markdown";
import { bindMarkdownEditor, highlightMarkdown, markdownEditor } from "../lib/markdownEditor";
import { loadingLabel } from "../lib/polish";
import { PREVIEW_LAYOUT_KEY, hasUnsavedEdits, type PreviewLayout } from "../lib/preview";
import { draftId, readLocal, writeLocal } from "../lib/resume";
import { documentRef, recordDocument } from "../services/bookmarks";
import { copyContents, copyText } from "../services/clipboard";

const previewDrafts = new WeakMap<Preview, string>();

export function editorValue() {
  return ui.preview ? previewDrafts.get(ui.preview) ?? (ui.previewMode === "edit" ? app.querySelector<HTMLTextAreaElement>("#editor")?.value ?? null : null) : null;
}

function localEditKey() {
  return ui.previewCtx && ui.previewCtx.kind !== "agents"
    ? draftId(ui.current.slug, ui.previewCtx.kind, ui.previewCtx.location, ui.previewCtx.kind === "tab" ? ui.fileSubdir : "", ui.previewCtx.name) : "";
}

export function dirtyPreview() { return !!ui.preview && hasUnsavedEdits("edit", editorValue(), ui.preview.text); }

export async function allowPreviewChange() {
  if (!dirtyPreview()) return true;
  if (ui.unsavedLocally) return ask("Discard unsaved changes?", "Draft storage failed. Changes to " + (ui.preview?.title ?? "this file") + " will be lost.", "Discard", true);
  return true;
}

function recoverEditor() {
  const key = localEditKey();
  const saved = key ? readLocal<{ saved: string; draft: string }>(key) : null;
  if (!ui.preview?.editable || !saved || typeof saved.draft !== "string" || saved.draft === ui.preview.text) return;
  if (saved.saved !== ui.preview.text) {
    const dialog = createDialog("handoff");
    dialog.innerHTML = `<form method="dialog"><h2>File changed since your draft</h2>
      <p>Compare this draft with the current file before saving.</p>
      <label>Saved file<textarea readonly rows="4"></textarea></label>
      <label>Local draft<textarea readonly rows="5"></textarea></label>
      <div class="handoffFoot"><button value="keep" autofocus>Keep file and draft</button><button value="restore">Edit draft</button></div></form>`;
    const fields = dialog.querySelectorAll("textarea");
    fields[0].value = ui.preview.text; fields[1].value = saved.draft;
    const doc = ui.preview;
    document.body.append(dialog);
    dialog.onclose = () => {
      if (dialog.returnValue === "restore" && ui.preview === doc) {
        previewDrafts.set(doc, saved.draft);
        ui.previewMode = "edit";
        render();
      }
    };
    dialog.showModal();
    return;
  }
  previewDrafts.set(ui.preview, saved.draft);
  if (ui.previewCtx && !isMarkdownName(ui.previewCtx.name)) ui.previewMode = "edit";
}

export async function showPreview(kind: "tab" | "shared", name: string) {
  const location = kind === "tab" ? ui.fileTab : ui.sharedFolder;
  if (kind === "shared") {
    if (ui.unsavedLocally && dirtyPreview()
        && !(await ask("Discard unsaved edits?", ui.preview?.title ?? "Current file", "Discard", true))) return;
    ui.preview = null;
  }
  ui.previewCtx = { kind, location, name };
  const requestCtx = ui.previewCtx;
  ui.previewMode = isMarkdownName(name) ? "render" : "source";
  ui.loading = loadingLabel(name); render();
  try {
    const result: Preview = ui.invokeFn
      ? await ui.invokeFn(kind === "tab" ? "preview_tab_file" : "preview_shared_file",
          kind === "tab" ? { slug: ui.current.slug, tab: ui.fileTab, name, subdir: ui.fileSubdir }
                         : { slug: ui.current.slug, folder: ui.sharedFolder, name })
      : { title: name, text: demoText[name] ?? "", path: `demo://${location}/${name}`,
          editable: isTextName(name), image: null,
          note: demoText[name] ? "" : "Binary file — no text preview." };
    if (ui.previewCtx !== requestCtx) return;
    if (kind==="tab" && !ui.restoring) recordDocument(documentRef(kind,name),"Recent");
    ui.preview = result;
    ui.unsavedLocally = false;
    recoverEditor();
  } catch (e) {
    if (ui.previewCtx !== requestCtx) return;
    ui.preview = { title: name, text: "", note: String(e), path: "", editable: false };
  }
  ui.loading = "";
  ui.previewJustOpened = kind !== "shared" || activeLayout() === "modal";
  render();
}

function showAgentsPreview() {
  ui.previewCtx = { kind: "agents", location: ui.current.slug, name: "AGENTS.md" };
  ui.previewMode = "render";
  ui.preview = { title: "AGENTS.md — assistant scope", text: ui.project.agents_preview,
    note: "", path: "AGENTS.md", editable: false, image: null };
  ui.previewJustOpened = true;
  render();
}

export async function closePreview(confirmUnsaved = true) {
  const origin = ui.previewCtx;
  if (ui.fileModal && ui.tab === "files") {
    ui.fileModal = false;
    if (ui.previewMode === "edit" || dirtyPreview()) ui.paneHidden = false;
    render();
    focusPreviewOrigin(origin);
    return;
  }
  if (!ui.preview) return;

  if (confirmUnsaved && ui.unsavedLocally && dirtyPreview()
      && !(await ask("Discard unsaved edits?", ui.preview?.title ?? "Current file", "Discard", true))) return;
  ui.preview = null; ui.previewCtx = null; ui.previewMode = "source";
  render();
  focusPreviewOrigin(origin);
}

function setPreviewLayout(layout: PreviewLayout) {
  if (ui.tab === "shared") {
    ui.sharedLayout = layout;
    try { localStorage.setItem(PREVIEW_LAYOUT_KEY + ".shared", layout); } catch { /* private mode */ }
    ui.previewJustOpened = layout === "modal";
    render(); return;
  }
  ui.previewLayout = layout;
  try { localStorage.setItem(PREVIEW_LAYOUT_KEY, layout); } catch { /* private mode */ }
  render();
}

export function layoutToggleHtml(): string {
  const btn = (l: PreviewLayout, label: string) =>
    `<button class="mini ${activeLayout() === l ? "on" : ""}" data-layout="${l}" aria-pressed="${activeLayout() === l}">${label}</button>`;
  return `<span class="layoutToggle" role="group" aria-label="Preview layout">${btn("modal", "Modal")}${btn("split", "Split")}</span>`;
}

function previewInnerHtml(): string {
  if (!ui.preview || !ui.previewCtx) return "";
  const md = isMarkdownName(ui.previewCtx.name);
  const draftText = previewDrafts.get(ui.preview) ?? ui.preview.text;
  const editableMd = md && ui.preview.editable && !ui.preview.note && !ui.preview.image;
  const modeBtn = (m: typeof ui.previewMode, label: string) =>
    `<button class="mini ${ui.previewMode === m ? "on" : ""}" data-pmode="${m}">${label}</button>`;
  const body = ui.preview.image
    ? `<div class="imgWrap"><img class="previewImg" src="${ui.preview.image}" alt="${esc(ui.preview.title)}" /></div>`
    : editableMd
    ? `${markdownEditor(draftText, ui.previewMode === "render")}
       <div class="chips"><button id="saveBtn">Save (backup first)</button><span class="muted" id="draftState">${draftText !== ui.preview.text ? "Draft saved locally" : ""}</span></div>`
    : ui.previewMode === "edit"
    ? `<textarea id="editor" class="editor" rows="16">${esc(ui.preview.text)}</textarea>
       <div class="chips"><button id="saveBtn">Save (backup first)</button></div>`
    : ui.previewMode === "render" && md
      ? `<div class="md">${renderMarkdown(ui.preview.text)}</div>`
      : md ? `<pre class="syntaxMd">${highlightMarkdown(ui.preview.text)}</pre>`
      : ui.preview.text ? `<pre>${esc(ui.preview.text)}</pre>` : "";
  return `<div class="previewHead">
      <div><div class="label">${esc(ui.preview.title)}</div>
      ${ui.preview.path ? `<div class="muted previewPath" title="${esc(ui.preview.path)}">${esc(ui.preview.path)}</div>` : ""}</div>
      <div class="chips previewBtns">
        ${ui.preview.editable ? `<button class="mini" id="discardLocalEdit" ${draftText === ui.preview.text ? "hidden" : ""}>Discard draft</button>` : ""}
        ${ui.preview.image ? "" : `${md ? modeBtn("render", "Render") : ""}${modeBtn("source", "Source")}`}
        ${replyControls()}
        ${md && ui.preview.editable && ui.previewCtx.kind === "shared" && ui.previewCtx.location === "outgoing" && !ui.preview.note ? `<button class="mini" id="attachOutgoing">Attach file</button><input type="file" hidden multiple id="chooseAttachment" />` : ""}
        ${ui.previewCtx.kind === "shared" && ui.previewCtx.location === ui.sharedFolder ? sharedMoveTargets(ui.sharedFolder).map(d =>
          `<button class="mini" data-move-name="${esc(ui.previewCtx!.name)}" data-move-dest="${d}">${moveLabel(d)}</button>`).join("") : ""}
        ${ui.preview.editable && !editableMd ? modeBtn("edit", "Edit") : ""}
        ${ui.preview.text ? `<button class="mini" id="copyAllBtn">Copy all</button>` : ""}
        ${ui.tab === "files" || ui.tab === "settings" ? "" : layoutToggleHtml()}
        <button class="mini" id="closePreviewBtn" title="Close (Esc)">Close ✕</button>
      </div>
    </div>
    ${ui.preview.note ? `<p class="status">${esc(ui.preview.note)}</p>` : ""}${body}`;
}

/** Split mode: preview pane beside the list. Modal mode: nothing inline. */
export function splitPreviewHtml(): string {
  if (!ui.preview || (ui.tab !== "files" && activeLayout() !== "split")) return "";
  return `<aside class="preview previewPane" aria-label="Preview">${previewInnerHtml()}</aside>`;
}

/** Modal mode: overlay dialog, backdrop/Esc/Close dismiss. */
export function modalPreviewHtml(): string {
  if (!ui.preview || !(ui.tab === "files" ? ui.fileModal : ui.tab === "settings" || activeLayout() === "modal")) return "";
  return `<div class="modalBackdrop" id="modalBackdrop">
    <div class="modalCard preview" role="dialog" aria-modal="true" aria-label="${esc(ui.preview.title)}">
      ${previewInnerHtml()}
    </div></div>`;
}

/** Wrap list (+ optional contact sheet) and, in split mode, the preview pane. */
export function listWithPreviewHtml(listHtml: string): string {
  if (ui.tab === "files") {
    const visible = !ui.paneHidden && !ui.fileModal;
    return `<div class="splitWrap">
      <div class="splitList">${listHtml}</div>
      <button id="paneToggle" aria-expanded="${visible}" title="${visible ? "Hide preview" : "Show preview"}" aria-label="${visible ? "Hide preview" : "Show preview"}">${visible ? "›" : "‹"}</button>
      ${visible ? splitPreviewHtml() || `<aside class="preview previewPane"><h2>Preview</h2><p class="muted">Select a file to preview it here.</p></aside>` : ""}
    </div>`;
  }
  if (!ui.preview || activeLayout() !== "split") return listHtml;
  return `<div class="splitWrap"><div class="splitList">${listHtml}</div>${splitPreviewHtml()}</div>`;
}

export function restorePreview(activeEditor: HTMLTextAreaElement | null, oldEditorKey: string | undefined, oldPaneKey: string | undefined, paneScroll: number) {
  if (ui.preview && ui.previewCtx && app.querySelector("#editor")) {
    const doc = ui.preview;
    const content = previewDrafts.get(doc) ?? doc.text;
    const key = localEditKey();
    bindMarkdownEditor(app, content, text => {
      if (text === doc.text) previewDrafts.delete(doc); else previewDrafts.set(doc, text);
      const status = app.querySelector("#draftState");
      ui.unsavedLocally = !writeLocal(key, text === doc.text ? null : { saved: doc.text, draft: text });
      if (status) status.textContent = ui.unsavedLocally ? "Draft storage full. Save before leaving." : text === doc.text ? "" : "Draft saved locally";
      const reset = app.querySelector<HTMLButtonElement>("#discardLocalEdit");
      if (reset) reset.hidden = text === doc.text;
    });
  }
  const source = app.querySelector<HTMLTextAreaElement>("#editor");
  if (source && !source.hidden) {
    source.dataset.documentKey = localEditKey();
    if (activeEditor && oldEditorKey && oldEditorKey === source.dataset.documentKey && !ui.previewJustOpened) {
      source.focus({ preventScroll: true });
      source.setSelectionRange(activeEditor.selectionStart, activeEditor.selectionEnd);
      source.scrollTop = activeEditor.scrollTop;
      source.scrollLeft = activeEditor.scrollLeft;
    }
  }
  const readingPane = app.querySelector<HTMLElement>(".previewPane,.modalCard");
  if (readingPane && ui.previewCtx) {
    readingPane.dataset.reader = localEditKey();
    if (oldPaneKey === readingPane.dataset.reader) readingPane.scrollTop = paneScroll;
  }
  if (ui.previewJustOpened) {
    ui.previewJustOpened = false;
    document.querySelector<HTMLButtonElement>("#closePreviewBtn")?.focus();
  }
}

export function bindPreview() {
  app.querySelectorAll<HTMLButtonElement>("[data-preview-name]").forEach((b) =>
    b.onclick = (event) => {
      const name = b.dataset.previewName!;
      if (ui.tab !== "files") return showPreview(b.dataset.previewKind as "tab" | "shared", name);
      clearTimeout(ui.pendingFileClick);
      const open = async (modal: boolean) => {
        if (!b.isConnected) return;
        if (ui.previewCtx?.name === name && ui.preview) {
          ui.previewJustOpened = modal;
          ui.fileModal = modal;
          if (!modal) ui.paneHidden = false;
          render();
          return;
        }

        if (ui.unsavedLocally && dirtyPreview()
            && !(await ask("Discard unsaved edits?", ui.preview?.title ?? "Current file", "Discard", true))) return;
        ui.fileModal = modal;
        if (!modal) ui.paneHidden = false;
        ui.preview = null;
        void showPreview("tab", name);
      };
      if (event.detail === 1) ui.pendingFileClick = window.setTimeout(() => open(false), 300);
      else open(event.detail >= 2);
    });
  const paneToggle = app.querySelector<HTMLButtonElement>("#paneToggle");
  if (paneToggle) paneToggle.onclick = () => {
    if (!ui.paneHidden && (ui.previewMode === "edit" || dirtyPreview())) {
      setToast("Save or cancel editing before hiding the preview.");
      render();
      return;
    }
    ui.paneHidden = !ui.paneHidden;
    render();
    app.querySelector<HTMLButtonElement>("#paneToggle")?.focus();
  };
  app.querySelectorAll<HTMLButtonElement>("[data-pmode]").forEach((b) =>
    b.onclick = () => { ui.previewMode = b.dataset.pmode as typeof ui.previewMode; render(); });
  const attach = app.querySelector<HTMLButtonElement>("#attachOutgoing");
  const choose = app.querySelector<HTMLInputElement>("#chooseAttachment");
  if (attach && choose && ui.previewCtx && ui.preview) {
    const slug = ui.current.slug, ctx = ui.previewCtx, expected = ui.preview.text;
    attach.onclick = () => {
      if (dirtyPreview()) {
        setToast("Save the brief before attaching files.", "error"); render(); return;
      }
      choose.click();
    };
    choose.onchange = async () => {
      const files = Array.from(choose.files ?? []);
      if (!files.length || !ui.invokeFn) return;
      attach.disabled = true;
      try {
        const attachments = [];
        for (const file of files) {
          attachments.push({ name: file.name, bytes: Array.from(new Uint8Array(await file.arrayBuffer())) });
        }
        if (ui.current.slug !== slug || ui.previewCtx !== ctx) return;
        if (dirtyPreview()) throw new Error("Save your edits before attaching files.");
        const updated = await ui.invokeFn("attach_outgoing", { slug, name: ctx.name, expected, attachments });
        if (ui.current.slug !== slug || ui.previewCtx !== ctx) return;
        const latest = editorValue();
        ui.preview = updated;
        if (latest !== null && latest !== expected) previewDrafts.set(updated, latest + updated.text.slice(expected.length));
        ui.previewMode = "render";
        ui.sharedFiles = await ui.invokeFn("list_shared", { slug, folder: "outgoing" });
        setToast("Attached files and appended SEE references.", "success");
      } catch (e) { setToast(String(e), "error"); }
      render();
    };
  }
  const copyAll = document.querySelector<HTMLButtonElement>("#copyAllBtn");
  if (copyAll && ui.previewCtx) copyAll.onclick = () =>
    dirtyPreview() ? copyText(editorValue()!) :
    ui.previewCtx!.kind === "agents" ? copyText(ui.preview?.text ?? "")
                                  : copyContents(ui.previewCtx!.kind, ui.previewCtx!.name);
  app.querySelectorAll<HTMLButtonElement>("[data-layout]").forEach((b) =>
    b.onclick = () => setPreviewLayout(b.dataset.layout as PreviewLayout));
  const closeBtn = document.querySelector<HTMLButtonElement>("#closePreviewBtn");
  if (closeBtn) closeBtn.onclick = () => closePreview();
  const backdrop = document.querySelector<HTMLElement>("#modalBackdrop");
  if (backdrop) backdrop.onclick = (e) => { if (e.target === backdrop) closePreview(); };
  const openAgents = document.querySelector<HTMLButtonElement>("#openAgentsBtn");
  if (openAgents) openAgents.onclick = () => showAgentsPreview();
  const discard = app.querySelector<HTMLButtonElement>("#discardLocalEdit");
  if (discard && ui.preview) discard.onclick = async () => {
    if (!ui.preview || !(await ask("Discard local draft?", "Return to the saved version of " + ui.preview.title + "?", "Discard", true))) return;
    if (!writeLocal(localEditKey(), null)) { setToast("Cannot discard the saved draft.", "error"); render(); return; }
    previewDrafts.delete(ui.preview);
    ui.unsavedLocally = false; render();
  };
  const saveBtn = document.querySelector<HTMLButtonElement>("#saveBtn");
  if (saveBtn && ui.previewCtx) saveBtn.onclick = async () => {
    const text = editorValue() ?? ui.preview?.text ?? document.querySelector<HTMLTextAreaElement>("#editor")!.value;
    const editingKey = localEditKey();
    if (saveBtn.disabled) return;
    saveBtn.disabled = true;
    const ctx = ui.previewCtx!;
    try {
      if (ui.invokeFn) {
        const saved = await ui.invokeFn("save_file",
        { slug: ui.current.slug, kind: ctx.kind, location: ctx.location, name: ctx.name, text, subdir: ctx.kind === "tab" ? ui.fileSubdir : "" });
        if (ui.previewCtx !== ctx) return;
        const slug = ui.current.slug;
        try {
          if (ctx.kind === "tab") {
            const entries = await ui.invokeFn("list_tab_files", { slug, tab: ctx.location, subdir: ui.fileSubdir });
            if (ui.previewCtx === ctx) ui.tabFiles = entries;
          } else {
            const entries = await ui.invokeFn("list_shared", { slug, folder: ctx.location });
            if (ui.previewCtx === ctx) ui.sharedFiles = entries;
          }
        } catch (error) { ui.listNote = "Saved, but the folder could not refresh: " + String(error); }
        if (ui.previewCtx !== ctx) return;
        const latest = editorValue();
        ui.preview = saved;
        if (latest !== null && latest !== text) {
          previewDrafts.set(saved, latest);
          ui.unsavedLocally = !writeLocal(editingKey, { saved: text, draft: latest });
        } else {
          writeLocal(editingKey, null);
          ui.unsavedLocally = false;
        }
      }
      else {
        demoText[ctx.name] = text;
        ui.preview = { ...ui.preview!, text };
      }
      ui.previewMode = isMarkdownName(ctx.name) ? (ui.previewMode === "source" ? "source" : "render") : "source";
      setToast(`Saved ${ctx.name} (backup written).`, "success");
    } catch (e) { setToast(String(e), "error"); }
    render();
  };
}

// Rendering replaces the original button, so resolve it again by document identity.
function focusPreviewOrigin(origin: typeof ui.previewCtx) {
  if (!origin) return;
  const trigger = origin.kind === "agents"
    ? app.querySelector<HTMLButtonElement>("#openAgentsBtn")
    : Array.from(app.querySelectorAll<HTMLButtonElement>("[data-preview-name]"))
        .find(button => button.dataset.previewKind === origin.kind && button.dataset.previewName === origin.name);
  (trigger ?? app.querySelector<HTMLButtonElement>('[data-uitab][aria-selected="true"]'))?.focus({ preventScroll: true });
}
