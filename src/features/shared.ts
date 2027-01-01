import { ask } from "../components/dom";
import { app, createDialog, esc } from "../components/dom";
import { fileRows } from "../components/fileRows";
import { folderBadge, linksFor, syncMail } from "../components/mail";
import { setToast } from "../components/notifications";
import { allowPreviewChange, dirtyPreview, editorValue, showPreview, splitPreviewHtml } from "../components/preview";
import { render } from "../core/render";
import { activeLayout, demoShared, incomingFolder, ui } from "../core/state";
import { type FileEntry } from "../core/types";
import { newHandoff, receiveFiles, savedBrief } from "../handoff";
import { SHARED_FOLDERS, sharedMoveTargets, type SharedFolder } from "../lib/files";
import { isMarkdownName } from "../lib/markdown";
import { moveShared } from "../services/fileOperations";
import { loadShared } from "../services/listings";

async function afterHandoff(slug: string, filename: string, original?: string) {
  if (ui.current.slug !== slug) return;
  await syncMail();
  if (ui.current.slug !== slug) return;
  setToast("Created in Outgoing: " + filename, "success");
  render();
  if (!original || ui.sharedFolder !== "incoming" || ui.tab !== "shared") return;
  const dialog = createDialog("handoff");
  dialog.innerHTML = `<form method="dialog"><h2>Reply created in Outgoing</h2>
    <p>${esc(filename)}</p><p>Mark <strong>${esc(original)}</strong> as read?</p>
    <div class="handoffFoot"><button value="keep" autofocus>Leave in Incoming</button>
    <button value="read">Mark as read</button></div></form>`;
  document.body.append(dialog);
  dialog.onclose = async () => {
    const move = dialog.returnValue === "read";
    if (ui.current.slug !== slug || ui.tab !== "shared" || ui.sharedFolder !== "incoming") return;
    if (move && ui.previewCtx?.name === original) await moveShared(original, "incoming/read", false);
    app.querySelector<HTMLButtonElement>("#replyBrief")?.focus({ preventScroll: true });
  };
  dialog.showModal();
}

function wireReplies() {
  const reply = app.querySelector<HTMLButtonElement>("#replyBrief");
  if (reply && ui.previewCtx && ui.preview) reply.onclick = () => {
    if (!ui.preview || !ui.previewCtx) return;
    const name = ui.previewCtx.name;
    newHandoff(outgoingWorkspace(), { name, text: editorValue() ?? ui.preview.text, image: ui.preview.image,
      note: ui.preview.note, markdown: isMarkdownName(name) });
  };
  app.querySelectorAll<HTMLButtonElement>("[data-reply-file]").forEach(button => {
    button.onclick = async () => {
      if (!(await allowPreviewChange())) return;
      const folder = button.dataset.replyFolder as SharedFolder;
      const name = button.dataset.replyFile!;
      const slug = ui.current.slug;
      ui.sharedFolder = folder;
      await loadShared();
      if (ui.current.slug === slug && ui.sharedFolder === folder && ui.tab === "shared") await showPreview("shared", name);
    };
  });
}

function sharedRows() {
  const entries=ui.sharedFiles.filter(f=>{
    if(ui.mailFilter==="Drafts") return incomingFolder() && !!savedBrief(ui.current.slug,f.name);
    if(ui.mailFilter==="Replied") return incomingFolder() && linksFor(f.name).length>0;
    if(ui.mailFilter==="Unread") return ui.sharedFolder==="incoming" && !f.is_dir;
    return true;
  });
  const draft=ui.mailFilter==="Drafts" && ui.sharedFolder==="outgoing" && savedBrief(ui.current.slug);
  if (draft) return '<button data-compose-draft>Resume outgoing draft</button>';
  if (!entries.length && ui.mailFilter!=="All") return '<p role="status">No matches in this folder.</p>';
  return fileRows(entries,"shared");
}

function sharedLabel(folder: SharedFolder) {
  return folder === "incoming/read" ? "Incoming · Read" : folder === "outgoing/read" ? "Outgoing · Read"
    : folder[0].toUpperCase() + folder.slice(1);
}

export function sharedWorkspace() {
  const outgoing = ui.sharedFolder === "outgoing";
  return `<div class="fileWorkspace sharedWorkspace">
    <nav class="folderRail" aria-label="Shared folders"><div class="chips">
      ${SHARED_FOLDERS.map(folder => `<button class="chip ${folder === ui.sharedFolder ? "on" : ""}"
        data-shared="${folder}" aria-pressed="${folder === ui.sharedFolder}"
        ${sharedMoveTargets(ui.sharedFolder).includes(folder) ? `data-drop="${folder}"` : ""}>${esc(sharedLabel(folder))} ${folderBadge(folder)}</button>`).join("")}
    </div></nav>
    <div class="sharedCenter">
      <section class="mailList" ${outgoing ? 'id="outgoingList"' : ""}>
        <div class="fileHeading"><h2>${esc(sharedLabel(ui.sharedFolder))}</h2>
          ${outgoing ? `<button id="newHandoff">${savedBrief(ui.current.slug) ? "Resume draft" : "+ New"}</button>` : ""}</div>
        ${outgoing ? '<div class="dropHint">Drop files here to copy to Outgoing</div>' : ""}
        ${ui.listNote ? `<p class="status">${esc(ui.listNote)}</p>` : ""}
        <div class="chips docTools">${(incomingFolder()?["All",...(ui.sharedFolder==="incoming"?["Unread"]:[]),"Drafts","Replied"]:outgoing?["All","Drafts"]:["All"]).map(f=>`<button class="chip" data-mail-filter="${f}" aria-pressed="${f===ui.mailFilter}">${f}</button>`).join("")}</div>
        <div class="mailRows" data-folder="${ui.sharedFolder}">${sharedRows()}</div>
        <div class="muted mailPath">${esc(ui.project.shared_root ?? "Project root")}</div>
      </section>
      ${activeLayout() === "split" ? splitPreviewHtml() || '<aside class="preview previewPane"><h2>Preview</h2><p class="muted">Select a file to preview it here.</p></aside>' : ""}
    </div>
  </div>`;
}

export function outgoingWorkspace() {
  const slug = ui.current.slug;
  const outgoing = ui.tab === "shared" && ui.sharedFolder === "outgoing";
  return {
    slug, outgoing, key: slug,
    created: (filename: string, original?: string) => afterHandoff(slug, filename, original),
    async names() {
      if (!ui.invokeFn) return demoShared.outgoing.map(f => f.name);
      const files = await ui.invokeFn("list_shared", { slug, folder: "outgoing" }) as FileEntry[];
      return [...files.map(f => f.name), ...Object.values(ui.mail.replies).flat().map(([,file]) => file)];
    },
    async save(brief: object | null, attachments: object[]) {
      if (!ui.invokeFn) throw new Error("Open AIDE desktop to save files.");
      await ui.invokeFn("create_outgoing", { slug, brief, attachments });
      if (ui.current.slug === slug && ui.tab === "shared" && ui.sharedFolder === "outgoing") {
        const entries = await ui.invokeFn("list_shared", { slug, folder: "outgoing" }).catch(() => null);
        if (entries && ui.current.slug === slug && ui.tab === "shared" && ui.sharedFolder === "outgoing") ui.sharedFiles = entries;
      }
    },
    message(message: string, failed: boolean) {
      if (slug !== ui.current.slug) return;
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

export function bindShared(mailScroll: number) {
  wireOutgoing();
  wireReplies();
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
    b.onclick = async () => {
      if (ui.unsavedLocally && dirtyPreview()
          && !(await ask("Discard unsaved edits?", ui.preview?.title ?? "Current file", "Discard", true))) return;
      ui.mailFilter="All"; ui.sharedFolder = b.dataset.shared as SharedFolder; loadShared();
    });
  app.querySelectorAll<HTMLButtonElement>("[data-move-name]").forEach((b) =>
    b.onclick = () => moveShared(b.dataset.moveName!, b.dataset.moveDest as SharedFolder));
}
