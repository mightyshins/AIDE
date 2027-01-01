import { ask } from "./components/dom";
import { invoke } from "@tauri-apps/api/core";

interface Plan {
  missing: boolean;
  milestone_folder: string;
  existing: string[];
  conflicts: string[];
  introduction: string;
  prompt: string;
  slug: string;
}

export function newWorkspace(activate: (slug: string) => Promise<void>, importing = false) {
  const dialog = document.createElement("dialog");
  dialog.className = "handoff workspaceWizard";
  dialog.setAttribute("aria-labelledby", "workspaceHeading");
  dialog.innerHTML = `<form>
    <div class="handoffTitle"><h2 id="workspaceHeading">${importing ? "Add existing project" : "New project"}</h2><span id="workspaceStep"></span></div>
    <section>
      <label for="workspacePath">Project folder</label>
      <div class="folderChoice"><input aria-label="Project folder" id="workspacePath" placeholder="Enter a full path or browse" autofocus />
        <button type="button" id="browseWorkspace">Browse…</button></div>
      <label>Project name<input id="workspaceName" placeholder="Defaults to the folder name" /></label>
      <p class="muted">${importing ? "Select an existing folder. Review matching files and folders before adding it." : "Choose an empty folder or enter a path to create a new folder."}</p>
    </section>
    <section hidden>
      <h3>Review layout</h3>
      <p class="workspaceLocation"></p>
      <ul class="rows"></ul>
      <p class="muted">${importing ? "Keep matches by default. Rename moves the original to a sibling name and creates a fresh replacement. References to the old name are not rewritten." : "Review the starter files before editing PROJECT.md."}</p>
    </section>
    <section hidden>
      <label>Project introduction · PROJECT.md<textarea id="introduction" rows="10"></textarea></label>
      <p class="muted">README.md is for GitHub. This editor saves PROJECT.md. Changes to an existing introduction get a backup.</p>
      <h3>Start your first assistant session</h3>
      <p>Tell the assistant to read PROJECT.md first. It explains the folder structure, workflow and who approves work.</p>
      <div class="promptBox"><p></p><button type="button" id="copyPrompt">Copy prompt</button></div>
    </section>
    <output role="alert"></output>
    <div class="handoffFoot"><button type="button" id="cancelWorkspace">Cancel</button>
      <button type="button" id="previousStep">Back</button><button class="mini on" type="submit">Review layout</button></div>
  </form>`;
  document.body.append(dialog);
  const form = dialog.querySelector("form")!;
  const folder = form.querySelector<HTMLInputElement>("#workspacePath")!;
  const name = form.querySelector<HTMLInputElement>("#workspaceName")!;
  const intro = form.querySelector<HTMLTextAreaElement>("#introduction")!;
  const status = form.querySelector("output")!;
  const next = form.querySelector<HTMLButtonElement>("[type=submit]")!;
  const back = form.querySelector<HTMLButtonElement>("#previousStep")!;
  const browse = form.querySelector<HTMLButtonElement>("#browseWorkspace")!;
  const copy = form.querySelector<HTMLButtonElement>("#copyPrompt")!;
  const cancel = form.querySelector<HTMLButtonElement>("#cancelWorkspace")!;
  const renames: Record<string, string> = {};
  let step = 0;
  let busy = false;
  let plan: Plan;
  let savedIntroduction = "";

  let previousPath = "";
  let previousName = "";
  function show(n: number) {
    step = n;
    form.querySelectorAll<HTMLInputElement>("[data-rename-entry]").forEach(field => field.required = n === 1);
    status.textContent = "";
    form.querySelectorAll("section").forEach((section, i) => section.hidden = i !== n);
    form.querySelector("#workspaceStep")!.textContent = "Step " + (n + 1) + " of 3";
    next.textContent = ["Review layout", "Edit introduction", plan?.missing ? "Create folder and finish setup" : "Finish setup"][n];
    back.hidden = n === 0;
    dialog.scrollTop = 0;
    if (!busy) (n === 2 ? intro : n === 0 ? folder : next).focus();
  }
  function suggestName() {
    if (!name.value.trim() || name.value === name.defaultValue) {
      name.defaultValue = folder.value.trim().split(/[\\/]/).filter(Boolean).pop() ?? "";
      name.value = name.defaultValue;
    }
  }
  folder.oninput = suggestName;
  browse.onclick = async () => {
    browse.disabled = true;
    try {
      const path = await invoke<string | null>("choose_workspace");
      if (path) { folder.value = path; suggestName(); }
    } catch (e) { status.textContent = String(e); }
    finally { browse.disabled = false; }
  };
  back.onclick = () => show(step - 1);
  cancel.onclick = () => dialog.close();
  dialog.oncancel = event => { if (busy) event.preventDefault(); };
  dialog.onclose = () => dialog.remove();
  copy.onclick = async () => {
    try {
      await navigator.clipboard.writeText(plan.prompt);
      copy.textContent = "Copied ✓";
      window.setTimeout(() => copy.textContent = "Copy prompt", 1600);
    } catch { status.textContent = "Select the prompt above and copy it manually."; }
  };
  form.onsubmit = async event => {
    event.preventDefault();
    if (busy) return;
    if (step === 1) {
      const previouslyRenamed = !!renames["PROJECT.md"];
      for (const key of Object.keys(renames)) delete renames[key];
      for (const field of Array.from(form.querySelectorAll<HTMLInputElement>("[data-rename-entry]"))) {
        if (!field.disabled) renames[field.dataset.renameEntry!] = field.value.trim();
      }
      const summary = Object.entries(renames).map(([entry, target]) => entry + " → " + target).join("\n");
      if (summary && !(await ask("Review workspace renames", "Finish will rename these originals and create standard replacements.\n" + summary, "Continue", true))) return;
      if (previouslyRenamed && !renames["PROJECT.md"]) intro.value = plan.introduction;
      if (!previouslyRenamed && renames["PROJECT.md"]) intro.value = "# " + name.value.trim() + "\n\n## Introduction\n\nDescribe the project and its goals.\n\nRead INSTRUCTIONS.md for the workflow.\n";
      show(2); return;
    }
    busy = true;
    next.disabled = back.disabled = cancel.disabled = browse.disabled = true;
    name.readOnly = folder.readOnly = intro.readOnly = true;
    status.textContent = "";
    try {
      const path = folder.value.trim(), title = name.value.trim();
      if (step === 0) {
        if (!path || !title) throw new Error("Choose a folder and enter a project name.");
        const result = await invoke<Plan>("workspace_plan", { folder: path, name: title, importing });
        if (previousPath !== path || previousName !== title || savedIntroduction !== result.introduction) {
          intro.value = result.introduction;
        }
        plan = result;
        savedIntroduction = plan.introduction;

        previousName = title; previousPath = path;
        for (const key of Object.keys(renames)) delete renames[key];
        form.querySelector(".workspaceLocation")!.textContent = title + " · " + path;
        form.querySelector(".promptBox p")!.textContent = plan.prompt;
        const list = form.querySelector("ul")!;
        list.replaceChildren();
        const entries = [".", "PROJECT.md", "README.md", "INSTRUCTIONS.md", "AGENTS.md", importing ? "TODO.md" : "AIDE/TODO.md",
          "incoming", "incoming/read", "outgoing", "outgoing/read", "context", plan.milestone_folder,
          "skills", "drafts", "approved", "archive"];
        for (const entry of entries) {
          const row = document.createElement("li");
          const label = document.createElement("span");
          const tag = document.createElement("strong");
          label.textContent = entry === "." ? "Project folder" : entry.endsWith(".md") ? entry : entry + "/";
          tag.textContent = (entry === "." ? !plan.missing : plan.existing.includes(entry)) ? "Existing" : "Create";
          row.append(label, tag);
          if (importing && plan.existing.includes(entry)) {
            const conflict = plan.conflicts.includes(entry);
            const toggle = document.createElement("button");
            toggle.type = "button";
            toggle.className = "mini";
            toggle.textContent = "Rename";
            const replacement = document.createElement("input");
            replacement.dataset.renameEntry = entry;
            replacement.setAttribute("aria-label", "Rename existing " + entry + " to");
            replacement.required = true;
            replacement.value = entry.split("/").pop()!.replace(/(\\.md)?$/i, "-original$1");
            replacement.disabled = replacement.hidden = true;
            const switchRename = () => {
              const rename = replacement.disabled;
              replacement.disabled = replacement.hidden = !rename;
              toggle.textContent = rename ? "Keep existing" : "Rename";
              tag.textContent = rename ? "Rename + create" : "Keep";
              if (rename) replacement.focus();
            };
            toggle.onclick = switchRename;
            tag.textContent = "Keep";
            row.append(toggle, replacement);
            if (conflict) { switchRename(); toggle.remove(); tag.textContent = "Wrong type · rename required"; }
          }
          list.append(row);
        }
        show(1);
        if (plan.missing) {
          form.querySelector(".workspaceLocation")!.textContent += " · The folder will be created when you finish setup.";
        }
      } else {
        if (!intro.value.trim()) throw new Error("Enter the project introduction.");
        status.textContent = "Saving workspace…";
        await invoke("finish_workspace", { folder: path, name: title, slug: plan.slug, existing: plan.existing,
          original: plan.introduction, introduction: intro.value, create: plan.missing, importing, renames });
        dialog.close();
        await activate(plan.slug);
      }
    } catch (e) { status.textContent = String(e); }
    finally {
      busy = false;
      next.disabled = back.disabled = cancel.disabled = browse.disabled = false;
      name.readOnly = folder.readOnly = intro.readOnly = false;
      if (dialog.open) (step === 1 ? next : step === 2 ? intro : folder).focus();
    }
  };
  show(0);
  dialog.showModal();
}
