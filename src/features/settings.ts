import { ask } from "../components/dom";
import { app, createDialog, esc } from "../components/dom";
import { setToast } from "../components/notifications";
import { layoutToggleHtml } from "../components/preview";
import { chooseTasks, refresh } from "../core/navigation";
import { render } from "../core/render";
import { ui } from "../core/state";
import { type ProjectInfo } from "../core/types";
import { APP_VERSION, SHORTCUT_HELP, emptyState, type Settings } from "../lib/polish";
import { saveSettings } from "../services/preferences";

export async function suggestIgnoreRules(projectList: ProjectInfo[]) {
  if (!ui.invokeFn) return;
  for (const project of projectList) {
    const key = "aide.ignore.v1." + project.slug;
    try {
      if (!project.ok || localStorage.getItem(key)) continue;
      const rules = await ui.invokeFn("project_ignore_rules", { slug: project.slug, add: false }) as string[];
      if (!rules.length) continue;
      const dialog = createDialog("handoff");
      dialog.style.cssText = "background:var(--row-a);color:var(--text);border:1px solid var(--muted);border-radius:8px;max-width:min(460px,90vw)";
      dialog.innerHTML = `<form method="dialog"><h2>Keep AIDE files local in ${esc(project.name)}?</h2>
        <p>Add these missing rules to .gitignore? Already tracked files stay tracked.</p>
        <pre>${esc(rules.join("\n"))}</pre>
        <button value="add">Add</button> <button value="skip">Skip</button></form>`;
      document.body.append(dialog);
      const answer = await new Promise<string>(resolve => {
        dialog.onclose = () => resolve(dialog.returnValue);
        dialog.showModal();
      });
      if (answer === "add") await ui.invokeFn("project_ignore_rules", { slug: project.slug, add: true });
      if (answer) localStorage.setItem(key, answer);
    } catch (e) {
      setToast(`${project.name}: ${String(e)}`, "error");
      render();
    }
  }
}

export function settingsPanel(): string {
  return `
      <div class="settingsOverview">
      <section class="settingsProject">
      <h2>Project · ${esc(ui.current.name)}</h2>
      <div class="chips"><button id="openAgentsBtn" ${ui.project.agents_exists ? "" : "disabled"}>AGENTS.md</button>
        <span class="muted">${ui.project.agents_exists ? esc(ui.current.name) + " · Assistant instructions" : esc(emptyState("agents"))}</span></div>
      <div class="chips"><button id="setupLayout" ${ui.invokeFn ? "" : "disabled"}>Set up project folders</button><span class="muted">Create missing standard folders and starter files. Existing files are preserved.</span></div>
      <div class="chips"><button id="chooseTasks">Choose checklist</button><span class="muted">Compare TODO.md and AIDE/TODO.md and review imports.</span></div>
      <h2>Project folders</h2>
      <ul class="rows">
        ${ui.project.tabs.map(tab => `<li>${esc(tab.name)}</li>`).join("")}
      </ul>
      <h2>Add folder</h2>
      <form id="projectFolder">
          <label>Folder action<select name="mode"><option value="create">Create subfolder</option><option value="link">Link existing folder</option></select></label>
          <label>Folder<input name="folder" aria-describedby="folderHint" required placeholder="drafts" /></label>
          <label>Files tab name<input name="tabName" required placeholder="Drafts" /></label>
          <button type="submit" ${ui.invokeFn ? "" : "disabled"}>Add folder</button>
          <p id="folderHint" class="muted" aria-live="polite">Create one subfolder under the project root. Enter a name without path separators.</p>
          <output role="status"></output>
      </form>
      </section>
      <section class="settingsApp">
      <h2>Appearance</h2>
      <ul class="rows">
        <li tabindex="0" class="fileRow"><span class="linkBtn">Theme <span class="muted">system follows Windows</span></span>
          ${(["system", "dark", "light"] as const).map((t) =>
            `<button class="mini ${ui.settings.theme === t ? "on" : ""}" data-theme="${t}" aria-pressed="${ui.settings.theme === t}">${t}</button>`).join("")}</li>
        <li tabindex="0" class="fileRow"><span class="linkBtn">Density <span class="muted">row height</span></span>
          ${(["comfortable", "compact"] as const).map((d) =>
            `<button class="mini ${ui.settings.density === d ? "on" : ""}" data-density="${d}" aria-pressed="${ui.settings.density === d}">${d}</button>`).join("")}</li>
        <li tabindex="0" class="fileRow"><span class="linkBtn">Shared preview layout</span>${layoutToggleHtml()}</li>
      </ul>
      <h2>Keyboard shortcuts</h2>
      <ul class="rows keyGuide">${SHORTCUT_HELP.map((h) => `<li tabindex="0" class="fileRow">
        <span class="linkBtn"><kbd>${esc(h.keys)}</kbd></span><span class="muted">${esc(h.does)}</span></li>`).join("")}</ul>
      <h2>About</h2>
      <ul class="rows aboutPanel">
        <li tabindex="0"><strong>AIDE</strong> <span class="muted">v${APP_VERSION} · Adaptive Intelligence for Daily Efficiency in workspace</span></li>
        <li tabindex="0" class="muted">Local-first project hub. Standard folder: Project checklist (state) · AGENTS.md (assistant scope) · context/milestones/M{n}.md. No accounts, no telemetry; config is code-adjacent — only load configs you trust.</li>
        <li tabindex="0" class="muted">Project: ${esc(ui.project.name)} (${esc(ui.project.slug)}) · ${ui.invokeFn ? "Tauri (real files)" : "browser demo data"}</li>
      </ul>
      </section>
      </div>`;
}

export function bindSettings() {
  const checklistButton=app.querySelector<HTMLButtonElement>("#chooseTasks");
  if(checklistButton) checklistButton.onclick=()=>void chooseTasks();
  const setup = app.querySelector<HTMLButtonElement>("#setupLayout");
  if (setup) setup.onclick = async () => {
    if (!ui.invokeFn || !(await ask(`Set up ${ui.current.name}?`, `Create missing root files and folders and keep existing milestone folders in place. Also create handoff folders in ${ui.project.shared_root ?? "the project root"}.`, "Set up"))) return;
    setup.disabled = true;
    try {
      await ui.invokeFn("setup_project_layout", { slug: ui.current.slug });
      setToast("Project folders ready.", "success");
      await refresh();
    } catch (e) { setToast(String(e), "error"); render(); }
  };
  const folderForm = app.querySelector<HTMLFormElement>("#projectFolder");
  if (folderForm) {
    const mode = folderForm.querySelector<HTMLSelectElement>("[name=mode]")!;
    const folder = folderForm.querySelector<HTMLInputElement>("[name=folder]")!;
    const hint = folderForm.querySelector<HTMLElement>("#folderHint")!;
    mode.onchange = () => {
      const link = mode.value === "link";
      folder.placeholder = link ? "context/research" : "drafts";
      hint.textContent = link
        ? "Enter an existing folder’s relative path or an absolute path within an allowed root."
        : "Create one subfolder under the project root. Enter a name without path separators.";
    };
  }
  if (folderForm) folderForm.onsubmit = async (event) => {
    event.preventDefault();
    if (!ui.invokeFn) return;
    const data = new FormData(folderForm);
    const slug = ui.current.slug;
    const name = String(data.get("tabName")).trim();
    const submit = folderForm.querySelector("button")!;
    submit.disabled = true;
    try {
      await ui.invokeFn("add_project_folder", { slug, name, folder: data.get("folder"), create: data.get("mode") === "create" });
      if (ui.current.slug !== slug) return;
      setToast(`${name} added to Files.`, "success");
      await refresh();
    } catch (error) {
      folderForm.querySelector("output")!.textContent = String(error);
      submit.disabled = false;
    }
  };
  app.querySelectorAll<HTMLButtonElement>("[data-theme]").forEach((b) =>
    b.onclick = () => { ui.settings = { ...ui.settings, theme: b.dataset.theme as Settings["theme"] }; saveSettings(); });
  app.querySelectorAll<HTMLButtonElement>("[data-density]").forEach((b) =>
    b.onclick = () => { ui.settings = { ...ui.settings, density: b.dataset.density as Settings["density"] }; saveSettings(); });
}
