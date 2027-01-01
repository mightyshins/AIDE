import { ask } from "../components/dom";
import { app, esc } from "../components/dom";
import { setToast } from "../components/notifications";
import { render } from "../core/render";
import { ui } from "../core/state";
import { emptyState } from "../lib/polish";
import { projectKey, readLocal, writeLocal } from "../lib/resume";
import { parseTags, removeSnippet, searchSnippets, type Snippet, updateSnippet } from "../lib/snippets";
import { writeClipboard } from "../services/clipboard";
import { savedIds, toggleId } from "../services/preferences";

export function availableSnippets() {
  if (ui.snippetFilter === "everything") return ui.snippets;
  return ui.snippets.filter(s => !s.project || s.project === ui.current.slug);
}

async function copyFromList(s:Snippet,button:HTMLButtonElement) {
  const slug=ui.current.slug;
  try {
    await writeClipboard(s.body);
    if(ui.current.slug!==slug)return;
    writeLocal(projectKey(slug,"copiedSnippets"),[s.id,...savedIds("copiedSnippets").filter(id=>id!==s.id)].slice(0,10));
    button.textContent="Copied ✓";
    window.setTimeout(()=>{if(button.isConnected)button.textContent="Copy";},1600);
  } catch {setToast("Copy failed. Select the text and copy manually.","error");render();}
}

function bindSnippetLists() {
  app.querySelectorAll<HTMLButtonElement>("[data-star]").forEach(b=>b.onclick=()=>{
    const id=b.dataset.star!;
    toggleId("favourites",id);
    render();
    const stars=Array.from(app.querySelectorAll<HTMLButtonElement>("[data-star]"));
    (stars.find(x=>x.dataset.star===id) ?? stars[0] ?? app.querySelector<HTMLButtonElement>("[data-collection]"))?.focus();
  });
  app.querySelectorAll<HTMLButtonElement>("[data-collection]").forEach(b=>b.onclick=()=>{
    writeLocal(projectKey(ui.current.slug,"collection"),b.dataset.collection);
    ui.snippetScroll=0;
    const list=app.querySelector(".snippetList");
    if(list)list.scrollTop=0;
    render();
    app.querySelector<HTMLButtonElement>("[data-collection][aria-pressed=true]")?.focus();
  });
  app.querySelectorAll<HTMLButtonElement>("[data-direct-copy]").forEach(b=>b.onclick=()=>{
    const s=ui.snippets.find(x=>x.id===b.dataset.directCopy);
    if(s)void copyFromList(s,b);
  });
}

export function snippetWorkspace() {
  if (ui.snippetProject !== ui.current.slug) {
    ui.snippetProject = ui.current.slug;
    ui.snippetFilter = "all";
    ui.snippetQuery = ui.selectedSnippet = "";
    ui.snippetScroll = 0;
    ui.composing = false;
    ui.editingSnippetId = null;
  }
  const favourites=savedIds("favourites");
  const recent=savedIds("copiedSnippets");
  const collection=readLocal<string>(projectKey(ui.current.slug,"collection")) ?? "All";
  const shown = searchSnippets(availableSnippets().filter(s =>
    ui.snippetFilter === "everything" || ui.snippetFilter === "all" || (ui.snippetFilter === "global" ? !s.project : !!s.project)), ui.snippetQuery)
    .filter(s=>collection==="Favourites"?favourites.includes(s.id):collection==="Recent"?recent.includes(s.id):true);
  if(collection==="Recent") shown.sort((a,b)=>recent.indexOf(a.id)-recent.indexOf(b.id));
  const active = shown.find(s => s.id === ui.selectedSnippet) ?? shown[0];
  ui.selectedSnippet = active?.id ?? "";
  const meta = (s: Snippet) => `<span class="snippetMeta">${esc(s.project || "Global")} &nbsp; ${s.tags.map(tag => "#" + esc(tag)).join(" &nbsp; ")}</span>`;
  return `<div class="snippetTools">
    <input type="search" id="snipSearch" aria-label="Search snippets" placeholder="Search snippets" value="${esc(ui.snippetQuery)}" />
    <select id="snippetFilter" aria-label="Filter snippets">
      ${[["everything","All projects"],["all","Project + global"],["project",ui.current.name],["global","Global only"]].map(([key,label]) =>
        `<option value="${key}" ${ui.snippetFilter === key ? "selected" : ""}>${esc(label)}</option>`).join("")}
    </select>
    ${["All","Favourites","Recent"].map(label=>`<button data-collection="${label}" aria-pressed="${collection===label}" ${ui.composing?"disabled":""}>${label}</button>`).join("")}
    <button id="newSnippet" ${ui.composing ? "disabled" : ""}>+ New snippet</button>
  </div>
  <div class="snippetSpace">
    <ul class="rows snippetList">${shown.map(s => `<li><button data-snippet="${esc(s.id)}" aria-pressed="${active === s}" ${ui.composing ? "disabled" : ""}>
      <strong>${esc(s.title)}</strong>${meta(s)}</button><button data-star="${esc(s.id)}" aria-pressed="${favourites.includes(s.id)}" aria-label="Favourite ${esc(s.title)}" ${ui.composing?"disabled":""}>${favourites.includes(s.id)?"★":"☆"}</button><button data-direct-copy="${esc(s.id)}" aria-label="Copy ${esc(s.title)}">Copy</button></li>`).join("") || `<li class="emptyState">${esc(emptyState(ui.snippetQuery || ui.snippetFilter !== "all" ? "snippets-search" : "snippets"))}</li>`}</ul>
    <section class="snippetDetail">${ui.composing ? `
      <div class="snipForm">
        <h2>${ui.editingSnippetId ? "Edit snippet" : "New snippet"}</h2>
        <label>Title<input id="snipTitle" value="${esc(ui.snipDraft.title)}" /></label>
        <label>Available in<select id="snipScope">
          <option value="${esc(ui.snipDraft.project || ui.current.slug)}" ${ui.snipDraft.project ? "selected" : ""}>${esc(ui.projects.find(p => p.slug === (ui.snipDraft.project || ui.current.slug))?.name ?? (ui.snipDraft.project || ui.current.slug))} only</option>
          <option value="" ${!ui.snipDraft.project ? "selected" : ""}>Global · all projects</option>
        </select></label>
        <label>Tags, comma separated<input id="snipTags" value="${esc(ui.snipDraft.tags)}" /></label>
        <label>Snippet body<textarea id="snipBody" rows="6">${esc(ui.snipDraft.body)}</textarea></label>
        <div><button id="snipSave">${ui.editingSnippetId ? "Update snippet" : "Save snippet"}</button> <button id="snipCancel">Cancel</button></div>
      </div>` : active ? `
      <div class="snippetHead"><div><h2>${esc(active.title)}</h2>${meta(active)}</div>
        <button id="snippetCopy" aria-live="polite">${ui.copiedId === active.id ? "Copied ✓" : "Copy"}</button>
        <details class="snippetMore"><summary aria-label="More actions">•••</summary><button id="snippetDelete">Delete</button></details>
      </div>
      <pre>${esc(active.body)}</pre><button id="snippetEdit">Edit</button>` : ""}
    </section>
  </div>`;
}

export function bindSnippets() {
  const list = app.querySelector<HTMLElement>(".snippetList");
  if (list) list.scrollTop = ui.snippetScroll;
  const search = app.querySelector<HTMLInputElement>("#snipSearch");
  if (search) search.oninput = () => {
    ui.snippetQuery = search.value;
    writeLocal(projectKey(ui.current.slug,"snippetQuery"),ui.snippetQuery);
    const pos = search.selectionStart ?? search.value.length;
    if (list) list.scrollTop = 0;
    render();
    const field = app.querySelector<HTMLInputElement>("#snipSearch")!;
    field.focus();
    field.setSelectionRange(pos, pos);
  };
  const filter = app.querySelector<HTMLSelectElement>("#snippetFilter");
  if (filter) filter.onchange = () => {
    ui.snippetFilter = filter.value;
    writeLocal(projectKey(ui.current.slug,"snippetScope"),ui.snippetFilter);
    if (list) list.scrollTop = 0;
    render();
  };
  app.querySelectorAll<HTMLButtonElement>("[data-snippet]").forEach(button => {
    button.onclick = () => {
      ui.selectedSnippet = button.dataset.snippet!;
      button.focus();
      render();
      app.querySelector<HTMLButtonElement>(".snippetList [aria-pressed=true]")?.focus({ preventScroll: true });
    };
  });
  const active = availableSnippets().find(s => s.id === ui.selectedSnippet);
  bindSnippetLists();
  const copy = app.querySelector<HTMLButtonElement>("#snippetCopy");
  if (copy && active) copy.onclick = async () => {
    try {
      const slug=ui.current.slug;
      await writeClipboard(active.body);
      if(slug!==ui.current.slug)return;
      writeLocal(projectKey(slug,"copiedSnippets"),[active.id,...savedIds("copiedSnippets").filter(id=>id!==active.id)].slice(0,10));
      ui.copiedId = active.id;
      copy.textContent = "Copied ✓";
      clearTimeout(ui.copyTimer);
      ui.copyTimer = window.setTimeout(() => {
        ui.copiedId = "";
        const button = app.querySelector("#snippetCopy");
        if (button) button.textContent = "Copy";
      }, 1600);
    } catch {
      setToast("Copy failed. Select the snippet text and copy manually.", "error");
      render();
    }
  };
  const beginSnippet = (s?: Snippet) => {
    ui.composing = true;
    ui.editingSnippetId = s?.id ?? null;
    ui.snipDraft = { title: s?.title ?? "", tags: s?.tags.join(", ") ?? "", body: s?.body ?? "", project: s?.project ?? ui.current.slug };
    render();
    app.querySelector<HTMLInputElement>("#snipTitle")?.focus();
  };
  const add = app.querySelector<HTMLButtonElement>("#newSnippet");
  if (add) add.onclick = () => beginSnippet();
  const edit = app.querySelector<HTMLButtonElement>("#snippetEdit");
  if (edit && active) edit.onclick = () => beginSnippet(active);
  const del = app.querySelector<HTMLButtonElement>("#snippetDelete");
  if (del && active) del.onclick = async () => {
    if (!(await ask("Delete snippet?", `“${active.title}” from ${active.project || "all projects"}`, "Delete", true))) return;
    try {
      ui.snippets = ui.invokeFn ? await ui.invokeFn("snippets_delete", { id: active.id }) : removeSnippet(ui.snippets, active.id);
      setToast("Snippet deleted.", "success");
    } catch (e) { setToast(String(e), "error"); }
    render();
  };
  const scope = app.querySelector<HTMLSelectElement>("#snipScope");
  if (scope) scope.onchange = () => { ui.snipDraft.project = scope.value; };
  const snipTitle = document.querySelector<HTMLInputElement>("#snipTitle");
  const snipTags = document.querySelector<HTMLInputElement>("#snipTags");
  const snipBody = document.querySelector<HTMLTextAreaElement>("#snipBody");
  if (snipTitle) snipTitle.oninput = () => { ui.snipDraft.title = snipTitle.value; };
  if (snipTags) snipTags.oninput = () => { ui.snipDraft.tags = snipTags.value; };
  if (snipBody) snipBody.oninput = () => { ui.snipDraft.body = snipBody.value; };
  const cancelSnip = document.querySelector<HTMLButtonElement>("#snipCancel");
  if (cancelSnip) cancelSnip.onclick = () => {
    ui.editingSnippetId = null; ui.composing = false; render();
  };
  const save = document.querySelector<HTMLButtonElement>("#snipSave");
  if (save) save.onclick = async () => {
    const editingId = ui.editingSnippetId;
    const project = ui.snipDraft.project;
    const title = snipTitle!.value;
    const body = snipBody!.value;
    const tags = parseTags(snipTags!.value);
    try {
      if (!title.trim() || !body.trim()) throw "Snippet needs a title and body.";
      if (ui.editingSnippetId) {
        const id = ui.editingSnippetId;
        if (ui.invokeFn) ui.snippets = await ui.invokeFn("snippets_update", { id, title, body, tags, project });
        else {
          const next = updateSnippet(ui.snippets, id, { title, body, tags });
          if (!next) throw "Snippet no longer exists.";
          ui.snippets = next.map(s => s.id === id ? { ...s, project } : s);
        }
        ui.editingSnippetId = null;
        setToast("Snippet updated.", "success");
      } else if (ui.invokeFn) {
        ui.snippets = await ui.invokeFn("snippets_save", { title, body, tags, project });
        setToast("Snippet saved.", "success");
      } else {
        ui.snippets = [{ id: `s${Date.now()}`, title: title.trim(), body, tags, project }, ...ui.snippets];
        setToast("Snippet saved.", "success");
      }
      ui.selectedSnippet = editingId ?? ui.snippets[0]?.id ?? "";
      ui.composing = false;
      ui.snippetQuery = "";
      if (ui.snippetFilter !== "everything") ui.snippetFilter = "all";
      if (list) list.scrollTop = 0;
    } catch (e) { setToast(String(e), "error"); }
    render();
  };
}
