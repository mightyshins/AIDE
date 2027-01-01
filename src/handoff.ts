import { ask } from "./components/dom";
import { markdownEditor, bindMarkdownEditor } from "./lib/markdownEditor";
import { renderMarkdown } from "./lib/markdown";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";

type Attachment = { name: string; token?: number; file?: File; tab?: string; source?: string; subdir?: string };
type Workspace = {
  slug: string;
  outgoing: boolean;
  names: () => Promise<string[]>;
  save: (brief: { title: string; body: string; filename: string; replyTo?: string } | null, files: object[]) => Promise<void>;
  message: (message: string, failed: boolean) => void;
  key: string;
  created: (filename: string, original?: string) => Promise<void>;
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
export async function submitFiles(work: Workspace, files: Attachment[], title?: string, body?: string, replyTo?: string) {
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
    const stem = (replyTo ? replyTo.replace(/\.(md|markdown)$/i, "") : title ?? "")
      .replace(/[<>:"/\\|?*]/g, "-").replace(/[. ]+$/, "");
    let filename = stem + ".md";
    if (replyTo) {
      let n = 1;
      do { filename = stem + "-reply-" + String(n++).padStart(3, "0") + ".md"; }
      while (names.has(filename.toLowerCase()));
    }
    const brief = title && body ? { title, body, filename: await reserve(filename), replyTo } : null;
    if (brief && !brief.filename.endsWith(".md")) throw new Error("Use a .md filename for the handoff.");
    const attachments = [];
    for (const { file, ...item } of files) {
      const name = await reserve(item.name);
      const bytes = file ? Array.from(new Uint8Array(await file.arrayBuffer())) : undefined;
      attachments.push({ ...item, name, bytes });
    }
    await work.save(brief, attachments);
    return brief?.filename;
  } finally { saving = false; }
}

type Original = { name: string; text: string; image?: string | null; note: string; markdown: boolean };
type SavedBrief = { title: string; body: string; files: string[]; seed?:string };
function draftKey(key: string, original?: string) {
  return "aide.brief.v1:" + JSON.stringify([key, original ?? null]);
}
export function savedBrief(key: string, original?: string): SavedBrief | null {
  try {
    const data = JSON.parse(localStorage.getItem(draftKey(key, original)) ?? "null");
    return data && typeof data.title === "string" && typeof data.body === "string" &&
      Array.isArray(data.files) && data.files.every((v: unknown) => typeof v === "string") ? data : null;
  } catch { return null; }
}

export async function newHandoff(work: Workspace, original?: Original, capture?: {text:string; saved:()=>void}) {
  if (draft || saving) return;
  const dialog = document.createElement("dialog");
  const draftScope = capture ? JSON.stringify(["quick-capture",work.key]) : work.key;
  const stored = savedBrief(draftScope, original?.name);
  const key = draftKey(draftScope, original?.name);
  const defaultTitle = original ? "Re: " + original.name : "";
  const changedCapture = capture && stored && stored.seed!==capture.text;
  if(changedCapture && !(await ask("Append capture?", "Add this capture to the previous handoff draft. Cancel keeps both texts separate.", "Append")))return;
  const initial = changedCapture ? [stored?.body,capture?.text].filter(Boolean).join("\n\n") : stored?.body ?? capture?.text ?? "";
  const pending = [...(stored?.files ?? [])];
  dialog.className = "handoff";
  dialog.setAttribute("aria-labelledby", "handoffHeading");
  dialog.innerHTML = `<form>
    <div class="handoffTitle"><h2 id="handoffHeading">${original ? "Reply in Outgoing" : "New handoff"}</h2><button type="button" aria-label="Close" data-cancel>✕</button></div>
    <label>Title *<input name="title" required autofocus placeholder="Shared UI review" /></label>
    <div class="chips"><strong>Markdown *</strong><button type="button" class="mini" data-compose-view="render">Render</button><button type="button" class="mini" data-compose-view="source">Source</button></div>
    <div class="composeArea"></div><div class="muted recoveryHint" role="status"></div>
    <div class="reselectFiles"></div>
    <div>Attachments <span class="muted">(optional)</span></div>
    <label class="dropHint">Drop files here or browse<input type="file" multiple /></label>
    <ul class="rows"></ul><output role="alert"></output>
    <div class="handoffFoot"><button type="button" id="discardBrief">Discard draft</button><button type="button" data-cancel>Close</button><button type="submit" class="mini on">${original ? "Create reply" : "Create in Outgoing"}</button></div>
  </form>`;
  document.body.append(dialog);
  const form = dialog.querySelector("form")!;
  const list = form.querySelector("ul")!;
  const picker = form.querySelector("input[type=file]") as HTMLInputElement;
  const output = form.querySelector("output")!;
  const files: Attachment[] = [];
  const titleField = form.querySelector<HTMLInputElement>("[name=title]")!;
  titleField.value = stored?.title ?? defaultTitle;
  const hint = form.querySelector<HTMLElement>(".recoveryHint")!;
  const area = form.querySelector<HTMLElement>(".composeArea")!;
  let body = initial;
  if (original) {
    dialog.classList.add("replyDialog");
    const aside = document.createElement("aside");
    const heading = document.createElement("h3");
    heading.textContent = original.name;
    aside.append(heading);
    const content = document.createElement("div");
    content.className = "md";
    if (original.image) {
      const image = document.createElement("img");
      image.src = original.image; image.alt = original.name;
      content.append(image);
    } else if (original.markdown) content.innerHTML = renderMarkdown(original.text);
    else content.textContent = original.text || original.note || "Original file";
    aside.append(content);
    dialog.prepend(aside);
    titleField.autofocus = false;
  }
  let completed = false;
  function persist() {
    if (completed) return;
    const title = titleField.value;
    const names = [...files.map(f => f.name), ...pending];
    try {
      if (title === defaultTitle && !body && !names.length) {
        localStorage.removeItem(key); hint.textContent = ""; return;
      }
      localStorage.setItem(key, JSON.stringify({ title, body, files: names, seed:capture?.text }));
      hint.textContent = "Draft saved locally. Reattach files after closing.";
    } catch { hint.textContent = "Local storage unavailable. Copy the text before closing."; }
  }
  function setView(rich: boolean) {
    area.innerHTML = markdownEditor(body, rich);
    bindMarkdownEditor(area, body, value => { body = value; persist(); });
    area.querySelectorAll("button").forEach(button => button.type = "button");
    form.querySelectorAll<HTMLButtonElement>("[data-compose-view]").forEach(button => {
      const pressed = button.dataset.composeView === (rich ? "render" : "source");
      button.classList.toggle("on", pressed);
      button.setAttribute("aria-pressed", String(pressed));
      button.onclick = () => setView(button.dataset.composeView === "render");
    });
  }
  setView(false);
  titleField.oninput = persist;
  if (stored) hint.textContent = "Draft restored.";
  if (capture) persist();
  form.querySelector<HTMLButtonElement>("#discardBrief")!.onclick = async () => {
    if (!(await ask("Discard handoff draft?", (titleField.value || "Untitled draft") + "\nThe draft and its attachment list will be removed.", "Discard", true))) return;
    localStorage.removeItem(key);
    completed = true;
    dialog.close();
  };
  function draw() {
    const waiting = form.querySelector(".reselectFiles")!;
    waiting.replaceChildren();
    pending.forEach((name, i) => {
      const row = document.createElement("div");
      const omit = document.createElement("button");
      omit.type = "button"; omit.textContent = "Remove";
      omit.onclick = () => { pending.splice(i, 1); draw(); persist(); };
      row.append("Reattach: " + name + " ", omit); waiting.append(row);
    });
    list.replaceChildren();
    files.forEach((item, index) => {
      const li = document.createElement("li");
      const remove = document.createElement("button");
      remove.type = "button";
      remove.textContent = "Remove";
      remove.onclick = () => { files.splice(index, 1); draw(); persist(); };
      li.append(item.name, remove);
      list.append(li);
    });
  }
  function append(items: Attachment[]) {
    if (saving) return;
    for (const item of items) {
      const i = pending.indexOf(item.name);
      if (i >= 0) pending.splice(i, 1);
      files.push(item);
    }
    persist();
    draw();
  }
  draw();
  draft = { dialog, append };
  if ("__TAURI_INTERNALS__" in window && /Windows/i.test(navigator.userAgent)) {
    const browse = document.createElement("button");
    browse.type = "button";
    browse.textContent = "Browse files…";
    const zone = picker.closest("label")!;
    const area = document.createElement("div");
    area.className = "dropHint";
    area.append("Drop files here or ", browse);
    zone.replaceWith(area);
    browse.onclick = async () => {
      browse.disabled = true;
      try {
        const { invoke } = await import("@tauri-apps/api/core");
        const selected = await invoke<[number,string][]>("choose_attachments");
        if (dialog.open && selected.length) append(selected.map(([token,name])=>({token,name})));
      } catch (error) { output.textContent = String(error); }
      finally { browse.disabled = false; browse.focus(); }
    };
  }
  picker.onchange = () => {
    append(Array.from(picker.files ?? [], file => ({ name: file.name, file })));
    picker.value = "";
  };
  dialog.oncancel = e => { if (saving) e.preventDefault(); };
  dialog.onclose = () => { persist(); draft = null; dialog.remove(); work.message("", false); };
  form.querySelectorAll<HTMLButtonElement>("[data-cancel]").forEach(b => b.onclick = () => dialog.close());
  form.onsubmit = async e => {
    e.preventDefault();
    const data = new FormData(form);
    const title = String(data.get("title")).trim();
    if (pending.length) { output.textContent = "Reattach or remove the listed files first."; return; }
    if (!title || !body.trim()) { output.textContent = "Enter a title and Markdown."; return; }
    const controls = form.querySelectorAll<HTMLInputElement | HTMLButtonElement | HTMLTextAreaElement>("input,button,textarea");
    controls.forEach(c => c.disabled = true);
    output.textContent = "Creating handoff…";
    try {
      const filename = await submitFiles(work, files, title, body, original?.name);
      completed = true;
      try { localStorage.removeItem(key); } catch { /* saved on disk */ }
      dialog.onclose = () => {
        draft = null;
        dialog.remove();
        if (filename) {
          capture?.saved();
          void work.created(filename, original?.name);
        }
      };
      dialog.close();
    } catch (error) {
      output.textContent = String(error);
      controls.forEach(c => c.disabled = false);
    }
  };
  dialog.showModal();
  if (original) area.querySelector<HTMLTextAreaElement>("textarea")?.focus();
}

export async function receiveFiles(work: Workspace, items: Attachment[]) {
  if (!items.length || saving) return;
  if (draft) { draft.append(items); return; }
  try {
    await submitFiles(work, items);
    work.message("Copied to Outgoing: " + items.map(i => i.name).join(", "), false);
  } catch (e) { work.message(String(e), true); }
}

export async function installDrops(workspace: () => Workspace | null,
  filesDrop: (target: Element, files: [number, string][]) => Promise<void>) {
  let hovered: Element | null = null;
  function highlightFolder(el: Element | null) {
    hovered?.classList.remove("receiving");
    hovered = el;
    hovered?.classList.add("receiving");
  }
  const target = () => draft?.dialog.querySelector(".dropHint") ?? document.querySelector("#outgoingList");
  const highlight = (on: boolean) => target()?.classList.toggle("receiving", on);
  await listen<[number, number, [number, string][]]>("handoff-drop", ({ payload: [x, y, files] }) => {
    highlight(false);
    highlightFolder(null);
    if (saving || !files.length || document.querySelector("dialog[open]:not(.handoff),.modalBackdrop")) return;
    const el = document.elementFromPoint(x / window.devicePixelRatio, y / window.devicePixelRatio);
    const folder = el?.closest("[data-drop-tab],[data-open-dir],.fileBrowser");
    if (!draft && folder && !document.querySelector("dialog[open]")) {
      void filesDrop(folder, files);
      return;
    }
    const work = workspace();
    if (!work || (!draft && !el?.closest("#outgoingList,[data-shared=outgoing]"))) return;
    void receiveFiles(work, files.map(([token, name]) => ({ token, name })));
  });
  await getCurrentWindow().onDragDropEvent(({ payload }) => {
    if (payload.type === "leave" || payload.type === "drop") { highlight(false); highlightFolder(null); return; }
    const { x, y } = payload.position;
    const el = document.elementFromPoint(x / window.devicePixelRatio, y / window.devicePixelRatio);
    highlightFolder(draft ? null : el?.closest("[data-drop-tab],[data-open-dir],.fileBrowser") ?? null);
    highlight(!!draft || !!el?.closest("#outgoingList"));
  });
}
