import { ask } from "../components/dom";
import { bindJobRows, busyJob, openLog } from "../components/actionRows";
import { app, createDialog, esc } from "../components/dom";
import { setToast } from "../components/notifications";
import { refresh } from "../core/navigation";
import { render } from "../core/render";
import { ui } from "../core/state";
import { deployReady } from "../lib/actions";
import { projectKey, writeLocal } from "../lib/resume";
import { runHousekeeping, startJob } from "../services/jobs";
import { savedIds } from "../services/preferences";

interface SavedHousekeeping {
  name:string;
  source_glob:string;
  dest:string;
  confirm:boolean;
  undo:boolean;
}

interface SavedAction {
  name:string;
  command:string[];
  cwd:string|null;
  confirm:boolean|null;
  readonly:boolean;
  detached:boolean;
  timeout_minutes:number|null;
}

function updateActionPins(oldName:string,newName?:string) {
  const pins=savedIds("pinnedActions");
  if(!pins.includes(oldName))return;
  const updated=pins.filter(id=>id!==oldName);
  if(newName)updated.unshift(newName);
  writeLocal(projectKey(ui.current.slug,"pinnedActions"),updated);
}

async function manageAction(name:string,remove:boolean,housekeeping:boolean) {
  const slug=ui.current.slug;
  if(!ui.invokeFn || busyJob(name)) {
    setToast(ui.invokeFn?"Wait for the action to finish.":"Open AIDE desktop to manage actions.","error");
    render();return;
  }
  try {
    const original:SavedAction|SavedHousekeeping=await ui.invokeFn("action_details",{slug,name,housekeeping});
    if(ui.current.slug!==slug)return;
    if(!remove) {openJobForm(housekeeping?"housekeeping":"action",original);return;}
    const dialog=createDialog("handoff jobForm");
    dialog.setAttribute("aria-labelledby","deleteActionTitle");
    dialog.innerHTML=`<form><h2 id="deleteActionTitle">Delete ${esc(name)}?</h2>
      <p>Remove this ${housekeeping?"housekeeping rule":"action"} from ${esc(ui.current.name)}. AIDE backs up the project configuration and keeps existing logs.</p>
      <output role="alert"></output>
      <div class="handoffFoot"><button type="button" autofocus>Cancel</button><button type="submit" class="dangerAction">Delete ${housekeeping?"rule":"action"}</button></div></form>`;
    document.body.append(dialog);
    const cancel=dialog.querySelector("button")!;
    const submit=dialog.querySelector<HTMLButtonElement>("[type=submit]")!;
    cancel.onclick=()=>dialog.close();
    dialog.oncancel=e=>{if(submit.disabled)e.preventDefault();};
    dialog.querySelector("form")!.onsubmit=async event=>{
      event.preventDefault();
      if(submit.disabled || slug!==ui.current.slug || !ui.invokeFn)return;
      submit.disabled=cancel.disabled=true;
      try {
        await ui.invokeFn("change_project_action",{slug,original,draft:null});
        dialog.close();
        if(ui.current.slug!==slug)return;
        if(housekeeping) delete ui.hkUndo[name];
        else updateActionPins(name);
        setToast(name+" deleted.","success");
        await refresh();
      } catch(error) {
        cancel.disabled=submit.disabled=false;
        dialog.querySelector("output")!.textContent=String(error);
      }
    };
    dialog.showModal();
  } catch(error) {
    if(ui.current.slug===slug){setToast(String(error),"error");render();}
  }
}

function bindActionMenus() {
  app.querySelectorAll<HTMLButtonElement>("[data-action-menu]").forEach(trigger=>{
    const menu=trigger.nextElementSibling as HTMLElement;
    const name=trigger.dataset.actionMenu!;
    const items=Array.from(menu.querySelectorAll("button"));
    menu.ontoggle=()=>{
      const open=menu.matches(":popover-open");
      trigger.setAttribute("aria-expanded",String(open));
      if(!open)return;
      const rect=trigger.getBoundingClientRect();
      menu.style.left=Math.max(4,rect.right-menu.offsetWidth)+"px";
      menu.style.top=(rect.bottom+menu.offsetHeight+6>innerHeight?Math.max(4,rect.top-menu.offsetHeight-4):rect.bottom+4)+"px";
      items[0].focus({preventScroll:true});
    };
    trigger.onclick=()=>menu.togglePopover();
    trigger.onkeydown=e=>{
      if(e.key==="ArrowDown"){e.preventDefault();menu.showPopover();}
    };
    menu.onkeydown=e=>{
      if(e.key==="Escape"){e.preventDefault();e.stopPropagation();menu.hidePopover();trigger.focus();return;}
      if(e.key==="ArrowDown" || e.key==="ArrowUp"){
        e.preventDefault();
        items[document.activeElement===items[0]?1:0].focus();
      }
    };
    items.forEach(item=>item.onclick=()=>{
      menu.hidePopover();
      trigger.focus();
      void manageAction(name,item.dataset.manage==="delete",trigger.dataset.housekeeping==="true");
    });
  });
}

function openJobForm(kind: "action" | "housekeeping", original?:SavedAction|SavedHousekeeping) {
  if (!ui.invokeFn) {
    setToast("Open AIDE desktop to save project configuration.", "error"); render(); return;
  }
  const invoke = ui.invokeFn;
  const slug = ui.current.slug;
  const housekeeping = kind === "housekeeping";
  const dialog = createDialog("handoff jobForm");
  dialog.setAttribute("aria-labelledby", "jobFormTitle");
  dialog.innerHTML = `<form>
    <h2 id="jobFormTitle">${housekeeping ? (original?"Edit housekeeping":"Add housekeeping") : original ? "Edit action" : "Add action"}</h2>
    <span class="muted">Project · ${esc(ui.current.name)}</span>
    <label>Name<input name="name" required autofocus placeholder="${housekeeping ? "Archive Markdown drafts" : "Git status"}" /></label>
    ${housekeeping ? `
      <label>Source folder<input name="source" required placeholder="drafts" /></label>
      <label>Filename pattern<input name="pattern" required placeholder="*.md" /></label>
      <label>Destination folder<input name="dest" required placeholder="archive" /></label>
      <p class="jobSummary" aria-live="polite"></p>
      <span class="muted">Confirmation and Undo are enabled. Existing files are never replaced.</span>` : `
      <label>Program<input name="program" required placeholder="git" /></label>
      <label>Arguments · one per line<textarea name="args" rows="3" placeholder="status&#10;--short"></textarea></label>
      <label>Working folder (optional)<input name="cwd" placeholder="Project root" /></label>
      <label class="jobCheck"><input type="checkbox" name="confirm" checked />Confirm before running</label>
      <label class="jobCheck"><input type="checkbox" name="readonly" />Label as read-only</label>
      <label class="jobCheck"><input type="checkbox" name="detached" />Launch without waiting for exit</label>
      <label>Timeout in minutes (optional)<input type="number" name="minutes" min="1" max="1440" /></label>
      <p class="jobSummary"></p>`}
    <span class="muted">Saving updates the project TOML and creates a backup. Run starts the job separately.</span>
    <output role="alert"></output>
    <div class="handoffFoot"><button type="button" id="cancelJob">Cancel</button>
      <button class="mini on" type="submit">${housekeeping ? "Save housekeeping" : "Save action"}</button></div>
  </form>`;
  document.body.append(dialog);
  const form = dialog.querySelector("form")!;
  const error = form.querySelector("output")!;
  const summary = form.querySelector(".jobSummary")!;
  const input = (key: string) => form.elements.namedItem(key) as HTMLInputElement;
  if(original && "source_glob" in original) {
    const split=Math.max(original.source_glob.lastIndexOf("/"), original.source_glob.lastIndexOf("\\"));
    input("name").value=original.name;
    input("source").value=original.source_glob.slice(0,split+1).replace(/([^:])[\\\/]$/, "$1");
    input("pattern").value=original.source_glob.slice(split+1);
    input("dest").value=original.dest;
  } else if(original && "command" in original) {
    input("name").value=original.name;
    input("program").value=original.command[0] ?? "";
    input("args").value=original.command.slice(1).join("\n");
    input("cwd").value=original.cwd ?? "";
    input("confirm").checked=original.confirm ?? false;
    input("readonly").checked=original.readonly;
    input("detached").checked=original.detached;
    input("minutes").value=String(original.timeout_minutes ?? "");
  }
  const value = (key: string) => input(key).value.trim();
  function draft() {
    const name = value("name");
    if (housekeeping) {
      const source = value("source"), pattern = value("pattern"), dest = value("dest");
      summary.textContent = `Move ${pattern || "matching files"} from ${source || "the source folder"} to ${dest || "the destination folder"}.`;
      return { kind, name, source, pattern, dest };
    }
    const detached = input("detached").checked;
    input("minutes").disabled = detached;
    const rawArgs=input("args").value;
    const args = original && "command" in original && rawArgs===original.command.slice(1).join("\n").replace(/\r\n?/g,"\n")
      ? original.command.slice(1) : rawArgs.split(/\r?\n/).filter(line => line.trim().length);
    const command = [value("program"), ...args];
    summary.textContent = "Command: " + command.map(arg => JSON.stringify(arg)).join(" ");
    return { kind, name, command, cwd: value("cwd") || null, detached,
      readonly: input("readonly").checked, confirm: input("confirm").checked,
      timeout_minutes: detached || !value("minutes") ? null : Number(value("minutes")) };
  }
  draft();
  form.oninput = () => { draft(); error.textContent = ""; };
  let saving = false;
  dialog.oncancel = e => { if (saving) e.preventDefault(); };
  form.querySelector<HTMLButtonElement>("#cancelJob")!.onclick = () => dialog.close();
  form.onsubmit = async event => {
    event.preventDefault();
    if (saving) return;
    const job = draft();
    const controls = form.querySelectorAll<HTMLInputElement | HTMLButtonElement | HTMLTextAreaElement>("input,textarea,button");
    saving = true;
    controls.forEach(c => c.disabled = true);
    try {
      if(original) {
        await invoke("change_project_action",{slug,original,draft:job});
        if(ui.current.slug===slug) {
          if(housekeeping) delete ui.hkUndo[original.name];
          else if(original.name!==job.name) updateActionPins(original.name,job.name);
        }
      } else await invoke("add_project_job", { slug, draft: job });
      dialog.close();
      if (ui.current.slug === slug) {
        setToast(`${job.name} saved.`, "success");
        await refresh();
      }
    } catch (e) {
      saving = false;
      controls.forEach(c => c.disabled = false);
      draft();
      error.textContent = String(e);
    }
  };
  dialog.showModal();
}

export function bindActions() {
  bindActionMenus();
  const addAction = app.querySelector<HTMLButtonElement>("#addAction");
  if (addAction) addAction.onclick = () => openJobForm("action");
  const addHousekeeping = app.querySelector<HTMLButtonElement>("#addHousekeeping");
  if (addHousekeeping) addHousekeeping.onclick = () => openJobForm("housekeeping");
  bindJobRows();
  app.querySelectorAll<HTMLButtonElement>("[data-run-action]").forEach((b) => b.onclick = async () => {
    const name = b.dataset.runAction!;
    if (b.dataset.confirm === "true" && !(await ask("Run action?", `${ui.current.name} · ${name}`, "Run"))) return;
    startJob("run_action", name);
  });
  app.querySelectorAll<HTMLButtonElement>("[data-deploy-dry]").forEach((b) => b.onclick = () => {
    const name = b.dataset.deployDry!;
    ui.dryRunDone[name] = false;
    startJob("deploy_dry_run", name, () => { ui.dryRunDone[name] = true; });
  });
  app.querySelectorAll<HTMLButtonElement>("[data-deploy-run]").forEach((b) => b.onclick = async () => {
    const name = b.dataset.deployRun!;
    if(busyJob(name) || !deployReady(ui.dryRunDone,name))return;
    const project = ui.current;
    const preview = ui.jobs.find(j => j.label === name + " (dry-run)" && j.status === "done");
    if (!preview || preview.slug !== project.slug) return;
    if (!(await ask(`Deploy ${name}?`, `${ui.current.name}\n${preview.started_label} · ${preview.detail}\nOnly newer files from this preview will be sent.`, "Deploy", true))) return;
    if (project !== ui.current || busyJob(name) ||
        ui.jobs.find(j => j.label === name + " (dry-run)" || j.label === name)?.id !== preview.id) return;
    ui.dryRunDone[name] = false;
    startJob("deploy_run", name, undefined, preview.id);
  });
  app.querySelectorAll<HTMLButtonElement>("[data-hk-run]").forEach((b) => b.onclick = async () => {
    const name = b.dataset.hkRun!, slug = ui.current.slug;
    try {
      const files: string[] = ui.invokeFn ? await ui.invokeFn("preview_housekeeping", { slug, name }) : [];
      if (slug !== ui.current.slug || !b.isConnected) return;
      if (b.dataset.confirm === "true") {
        const dialog = createDialog("handoff decision");
        dialog.innerHTML = `<form method="dialog"><h2>Run ${esc(name)}?</h2>
          <p>${files.length} matching files. Existing destinations will be skipped.</p>
          <ul class="rows" style="max-height:40vh;overflow:auto;overflow-wrap:anywhere">${files.map(f=>`<li>${esc(f)}</li>`).join("")}</ul>
          <div class="handoffFoot"><button autofocus value="cancel">Cancel</button>
          <button class="mini on" value="move" ${files.length ? "" : "disabled"}>Move files</button></div></form>`;
        document.body.append(dialog);
        dialog.showModal();
        await new Promise<void>(resolve => dialog.onclose = () => resolve());
        if (dialog.returnValue !== "move" || slug !== ui.current.slug) return;
      }
      await runHousekeeping(name, false, files);
    } catch (e) { setToast(String(e), "error"); render(); }
  });
  app.querySelectorAll<HTMLButtonElement>("[data-hk-undo]").forEach((b) => b.onclick = () =>
    runHousekeeping(b.dataset.hkUndo!, true));
  app.querySelectorAll<HTMLButtonElement>("[data-job-log]").forEach((b) => b.onclick = () => {
    const job = ui.jobs.find((j) => j.id === b.dataset.jobLog);
    if (job) openLog(job);
  });
  const closeLog = document.querySelector<HTMLButtonElement>("#closeLogBtn");
  if (closeLog) closeLog.onclick = () => { ui.logView = null; render(); };
}
