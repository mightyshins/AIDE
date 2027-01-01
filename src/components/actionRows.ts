import { app, esc } from "./dom";
import { setToast } from "./notifications";
import { render } from "../core/render";
import { ui } from "../core/state";
import { type JobInfo } from "../core/types";
import { deployReady } from "../lib/actions";
import { projectKey } from "../lib/resume";
import { savedIds, toggleId } from "../services/preferences";

export function jobKey(name:string) {return projectKey(ui.current.slug,"running/"+name);}

export function busyJob(name:string) {
  return startingJobs.has(jobKey(name)) || ui.jobs.some(j=>j.status==="running" && (j.label===name || j.label===name+" (dry-run)"));
}

export function jobSummary(name:string) {
  const latest=ui.jobs.find(j=>j.label===name);
  const previous=ui.jobs.find(j=>j.label===name && j.status!=="running");
  return `<span class="inlineJob" aria-live="polite">
    ${busyJob(name)?"Running…":""}
    ${previous?`Last · ${esc(previous.status)} · ${esc(previous.started_label)}`:""}
    ${previous?.status==="failed"?`<button class="mini" data-failure="${esc(previous.id)}">Failure log</button>`:""}
    ${latest?.status==="running"?`<button class="mini" data-failure="${esc(latest.id)}">Live log</button>`:""}
  </span>`;
}

export function bindJobRows() {
  app.querySelectorAll<HTMLButtonElement>("[data-pin-action]").forEach(b=>b.onclick=()=>{
    toggleId("pinnedActions",b.dataset.pinAction!);
    render();
    Array.from(app.querySelectorAll<HTMLButtonElement>("[data-pin-action]")).find(x=>x.dataset.pinAction===b.dataset.pinAction)?.focus();
  });
  app.querySelectorAll<HTMLButtonElement>("[data-failure]").forEach(b=>b.onclick=()=>{
    const job=ui.jobs.find(j=>j.id===b.dataset.failure);
    if(job) void openLog(job);
  });
  app.querySelectorAll<HTMLButtonElement>("[data-run-action],[data-deploy-dry],[data-deploy-run]").forEach(b=>{
    const name=b.dataset.runAction ?? b.dataset.deployDry ?? b.dataset.deployRun!;
    b.disabled=busyJob(name) || (b.hasAttribute("data-deploy-run") && !deployReady(ui.dryRunDone,name));
  });
}

function jobMenu(name:string,housekeeping:boolean) {
  return `            <button type="button" class="actionDots" data-housekeeping="${housekeeping}" data-action-menu="${esc(name)}" aria-label="More options for ${esc(name)}" aria-expanded="false" aria-haspopup="menu">⋯</button>
            <div popover="auto" role="menu" class="actionMenu" aria-label="${esc(name)}">
              <button type="button" role="menuitem" data-manage="edit">Edit</button>
              <button type="button" role="menuitem" data-manage="delete">Delete</button>
            </div>`;
}

export function actionsPanel(): string {
  return `
      <div class="actionWorkspace">
        <section class="commandColumn" aria-label="Project commands">
          <div class="actionHeading"><h2>Actions</h2><button id="addAction">+ Add action</button></div>
          ${ui.project.actions.length ? `<ul class="rows">${[...ui.project.actions].sort((a,b)=>Number(savedIds("pinnedActions").includes(b.name))-Number(savedIds("pinnedActions").includes(a.name))).map(a => `<li class="fileRow">
            <div><strong>${esc(a.name)}</strong><span class="muted">${[
              a.readonly && "Read-only", a.detached && "Detached", a.confirm && "Confirmation required"
            ].filter(Boolean).join(" · ")}</span></div>
            ${jobSummary(a.name)}
            <button class="mini" data-pin-action="${esc(a.name)}" aria-pressed="${savedIds("pinnedActions").includes(a.name)}" aria-label="Pin ${esc(a.name)}">${savedIds("pinnedActions").includes(a.name)?"Unpin":"Pin"}</button>
            <button class="mini" data-run-action="${esc(a.name)}" data-confirm="${a.confirm}">Run</button>
            ${jobMenu(a.name,false)}
          </li>`).join("")}</ul>` : `<p class="muted">No actions configured for ${esc(ui.current.name)}.</p>`}
          ${ui.project.deploys.length ? `<h2>Deploy</h2>
            <ul class="rows">${ui.project.deploys.map(d => `<li class="fileRow">
              <div><strong>${esc(d.name)}</strong><span class="muted">${esc(d.target)}</span></div>
              <button class="mini" data-deploy-dry="${esc(d.name)}">Dry-run</button>
              <button class="mini" data-deploy-run="${esc(d.name)}" ${deployReady(ui.dryRunDone, d.name) ? "" : "disabled title=\"Dry-run first\""}>Deploy</button>
            </li>`).join("")}</ul>
            <p class="muted">Dry-run lists changes without sending files. Confirm to send only newer files using the configured SSH key.</p>` : ""}
          <div class="actionHeading"><h2>Housekeeping</h2><button id="addHousekeeping">+ Add housekeeping</button></div>
          ${ui.project.housekeeping.length ? `<ul class="rows">${ui.project.housekeeping.map(h => `<li class="fileRow">
            <div><strong>${esc(h.name)}</strong><span class="muted">${h.source_glob && h.dest ? esc(h.source_glob + " → " + h.dest) : ""}</span></div>
            <button class="mini" data-hk-run="${esc(h.name)}" data-confirm="${h.confirm}">Run</button>
            ${jobMenu(h.name,true)}
            ${h.undo && ui.hkUndo[h.name] ? `<button class="mini" data-hk-undo="${esc(h.name)}">Undo</button>` : ""}
          </li>`).join("")}</ul>` : '<p class="muted">No housekeeping configured.</p>'}
        </section>
        <section class="jobColumn">
          <h2>Jobs this session</h2>
          ${ui.jobs.length ? `<ul class="rows">${ui.jobs.map(j => `<li class="fileRow">
            <div><strong>${esc(j.label)}</strong><span class="muted">${esc(j.status)} · ${esc(j.started_label)}${j.detail ? " · " + esc(j.detail) : ""}</span></div>
            <button class="mini" data-job-log="${esc(j.id)}">Log</button>
          </li>`).join("")}</ul>` : '<p class="muted">No jobs yet.</p>'}
          ${ui.logView ? `<div class="preview"><div class="previewHead"><strong>${esc(ui.logView.title)}</strong>
            <button class="mini" id="closeLogBtn">Close ✕</button></div><pre>${esc(ui.logView.text)}</pre></div>` : ""}
        </section>
      </div>`;
}

export const startingJobs=new Set<string>();

export async function openLog(job: JobInfo) {
  try {
    const text = ui.invokeFn
      ? await ui.invokeFn("job_log", { slug: ui.current.slug, logName: job.log_name })
      : `${job.label} demo log\n— done`;
    ui.logView = { title: job.log_name, text };
  } catch (e) { setToast(String(e), "error"); }
  render();
}
