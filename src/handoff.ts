import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";

type Attachment = { name: string; token?: number; file?: File; tab?: string; source?: string; subdir?: string };
type Workspace = {
  slug: string;
  outgoing: boolean;
  names: () => Promise<string[]>;
  save: (brief: { title: string; body: string; filename: string } | null, files: object[]) => Promise<void>;
  message: (message: string, failed: boolean) => void;
};

let draft: { dialog: HTMLDialogElement; append: (items: Attachment[]) => void } | null = null;
let saving = false;

function validateName(name: string) {
  if (!name.trim() || /[<>:"/\\|?*\x00-\x1f]|[. ]$/.test(name) || name === "..") {
    throw new Error("Choose a valid filename without path separators or trailing spaces.");
  }
}

function renameConflict(original: string) {
  const dialog = document.createElement("dialog");
  dialog.className = "handoff conflict";
  dialog.innerHTML = `<form method="dialog"><h2>Filename already in use</h2>
    <label>Choose another filename<input required autofocus /></label>
    <div class="handoffFoot"><button type="button" data-abort>Cancel</button>
    <button type="submit" value="rename" class="mini on">Use name</button></div></form>`;
  document.body.append(dialog);
  const field = dialog.querySelector("input")!;
  dialog.querySelector<HTMLButtonElement>("[data-abort]")!.onclick = () => dialog.close();
  field.value = original;
  dialog.showModal();
  field.setSelectionRange(0, original.lastIndexOf(".") > 0 ? original.lastIndexOf(".") : original.length);
  return new Promise<string>(resolve => {
    dialog.onclose = () => {
      resolve(dialog.returnValue === "rename" ? field.value.trim() : "");
      dialog.remove();
    };
  });
}
async function submitFiles(work: Workspace, files: Attachment[], title?: string, body?: string) {
  if (saving) throw new Error("An Outgoing copy is already in progress.");
  saving = true;
  try {
    const names = new Set((await work.names()).map(n => n.toLowerCase()));
    async function reserve(original: string) {
      let name = original;
      while (names.has(name.toLowerCase())) {
        const replacement = await renameConflict(name);
        if (!replacement) throw new Error("Copy cancelled. No files changed.");
        name = replacement.trim();
      }
      validateName(name);
      names.add(name.toLowerCase());
      return name;
    }
    const brief = title && body ? {
      title, body, filename: await reserve(title.replace(/[<>:"/\\|?*]/g, "-").replace(/[. ]+$/, "") + ".md")
    } : null;
    if (brief && !brief.filename.endsWith(".md")) throw new Error("Use a .md filename for the handoff.");
    const attachments = [];
    for (const { file, ...item } of files) {
      const name = await reserve(item.name);
      const bytes = file ? Array.from(new Uint8Array(await file.arrayBuffer())) : undefined;
      attachments.push({ ...item, name, bytes });
    }
    await work.save(brief, attachments);
  } finally { saving = false; }
}

export function newHandoff(work: Workspace) {
  if (draft || saving) return;
  const dialog = document.createElement("dialog");
  dialog.className = "handoff";
  dialog.setAttribute("aria-labelledby", "handoffHeading");
  dialog.innerHTML = `<form>
    <div class="handoffTitle"><h2 id="handoffHeading">New handoff</h2><button type="button" aria-label="Close" data-cancel>✕</button></div>
    <label>Title *<input name="title" required autofocus placeholder="Shared UI review" /></label>
    <label>Markdown *<textarea name="body" required rows="6" placeholder="What should the recipient do?"></textarea></label>
    <div>Attachments <span class="muted">(optional)</span></div>
    <label class="dropHint">Drop files here or browse<input type="file" multiple /></label>
    <ul class="rows"></ul><output role="alert"></output>
    <div class="handoffFoot"><button type="button" data-cancel>Cancel</button><button type="submit" class="mini on">Create in Outgoing</button></div>
  </form>`;
  document.body.append(dialog);
  const form = dialog.querySelector("form")!;
  const list = form.querySelector("ul")!;
  const picker = form.querySelector("input[type=file]") as HTMLInputElement;
  const output = form.querySelector("output")!;
  const files: Attachment[] = [];
  function draw() {
    list.replaceChildren();
    files.forEach((item, index) => {
      const li = document.createElement("li");
      const remove = document.createElement("button");
      remove.type = "button";
      remove.textContent = "Remove";
      remove.onclick = () => { files.splice(index, 1); draw(); };
      li.append(item.name, remove);
      list.append(li);
    });
  }
  function append(items: Attachment[]) {
    if (saving) return;
    files.push(...items);
    draw();
  }
  draft = { dialog, append };
  picker.onchange = () => {
    append(Array.from(picker.files ?? [], file => ({ name: file.name, file })));
    picker.value = "";
  };
  dialog.oncancel = e => { if (saving) e.preventDefault(); };
  dialog.onclose = () => { draft = null; dialog.remove(); };
  form.querySelectorAll<HTMLButtonElement>("[data-cancel]").forEach(b => b.onclick = () => dialog.close());
  form.onsubmit = async e => {
    e.preventDefault();
    const data = new FormData(form);
    const title = String(data.get("title")).trim();
    const body = String(data.get("body"));
    if (!title || !body.trim()) { output.textContent = "Enter a title and Markdown."; return; }
    const controls = form.querySelectorAll<HTMLInputElement | HTMLButtonElement | HTMLTextAreaElement>("input,button,textarea");
    controls.forEach(c => c.disabled = true);
    output.textContent = "Creating handoff…";
    try {
      await submitFiles(work, files, title, body);
      dialog.close();
      work.message("Handoff created in Outgoing.", false);
    } catch (error) {
      output.textContent = String(error);
      controls.forEach(c => c.disabled = false);
    }
  };
  dialog.showModal();
}

export async function receiveFiles(work: Workspace, items: Attachment[]) {
  if (!items.length || saving) return;
  if (draft) { draft.append(items); return; }
  try {
    await submitFiles(work, items);
    work.message("Copied to Outgoing: " + items.map(i => i.name).join(", "), false);
  } catch (e) { work.message(String(e), true); }
}

export async function installDrops(workspace: () => Workspace | null) {
  const target = () => draft?.dialog.querySelector(".dropHint") ?? document.querySelector("#outgoingList");
  const highlight = (on: boolean) => target()?.classList.toggle("receiving", on);
  await listen<[number, number, [number, string][]]>("handoff-drop", ({ payload: [x, y, files] }) => {
    highlight(false);
    const work = workspace();
    if (saving || !work || !files.length || document.querySelector("dialog[open]:not(.handoff),.modalBackdrop")) return;
    const el = document.elementFromPoint(x / window.devicePixelRatio, y / window.devicePixelRatio);
    if (!draft && !el?.closest("#outgoingList,[data-shared=outgoing]")) return;
    void receiveFiles(work, files.map(([token, name]) => ({ token, name })));
  });
  await getCurrentWindow().onDragDropEvent(({ payload }) => {
    if (payload.type === "leave" || payload.type === "drop") { highlight(false); return; }
    const { x, y } = payload.position;
    const el = document.elementFromPoint(x / window.devicePixelRatio, y / window.devicePixelRatio);
    highlight(!!draft || !!el?.closest("#outgoingList"));
  });
}