import { actionsPanel } from "../components/actionRows";
import { bindCapture } from "../components/capture";
import { app, esc } from "../components/dom";
import { bindFileMenu, ctxMenuHtml } from "../components/fileMenu";
import { bindNotifications, notificationPanel } from "../components/notifications";
import { bindPreview, modalPreviewHtml, restorePreview } from "../components/preview";
import { bindNavigation, rememberPlace } from "./navigation";
import { todoView, ui } from "./state";
import { type UiTab } from "./types";
import { bindActions } from "../features/actions";
import { bindChecklist, checklistPanel, taskKey } from "../features/checklist";
import { bindFiles, filesPanel } from "../features/files";
import { bindSettings, settingsPanel } from "../features/settings";
import { bindShared, sharedWorkspace } from "../features/shared";
import { availableSnippets, bindSnippets, snippetWorkspace } from "../features/snippets";
import { nowText, runningJobs, unreadCount } from "../lib/actions";
import { APP_VERSION } from "../lib/polish";
import { projectKey, readLocal, writeLocal } from "../lib/resume";
import { bindDocuments, taskTitle } from "../services/documents";
import { preference } from "../services/preferences";
import { openHistory } from "../features/history";
import { openProvenance } from "../features/provenance";

function panelHtml(): string {
  switch (ui.tab) {
    case "checklist": return checklistPanel();
    case "files": return filesPanel();
    case "snippets": return snippetWorkspace();
    case "shared": return sharedWorkspace();
    case "actions": return actionsPanel();
    case "settings": return settingsPanel();
  }
}

function compactNext(task:string) {
  return `<details><summary>${esc(task.slice(0,74))}${task.length>74?"…":""}</summary>${esc(task)}</details>`;
}

function nextSummary(task: string) {
  if (task.length <= 95) return esc(task);
  const key = projectKey(ui.current.slug, "next");
  ui.expandedTask = readLocal<string>(key) === task ? task : "";
  const parts = task.split(/\s+—\s+|\n/);
  const action = parts.find(part => /^(check|run|open|review|verify)\s/i.test(part));
  const title = action ? action.split(/\.\s+/)[0] : parts[0];
  const summary = title.length > 95 ? title.slice(0, 95).replace(/\s+\S*$/, "") + "…" : title;
  return `${esc(summary)}<details id="taskDetails" ${ui.expandedTask === task ? "open" : ""}><summary>Details</summary>${esc(task)}</details>`;
}

export function renderWorkspace() {
  const oldPane = app.querySelector<HTMLElement>(".previewPane,.modalCard");
  const oldPaneKey = oldPane?.dataset.reader;
  const previousList = app.querySelector(".snippetList");
  if (previousList && ui.snippetProject === ui.current.slug) ui.snippetScroll = previousList.scrollTop;
  const activeEditor = app.querySelector<HTMLTextAreaElement>("#editor:focus");
  const oldEditorKey = activeEditor?.dataset.documentKey;
  const oldMail = app.querySelector<HTMLElement>(".mailRows");
  const mailScroll = oldMail?.dataset.folder === ui.sharedFolder ? oldMail.scrollTop : 0;
  const fileScroll = app.querySelector(".fileBrowser .splitList")?.scrollTop ?? 0;
  const paneScroll = app.querySelector(".previewPane,.modalCard")?.scrollTop ?? 0;
  const captureText = readLocal<string>(projectKey(ui.current.slug, "capture")) ?? "";
  const tabBtn = (id: UiTab, label: string, badge = "") =>
    `<button role="tab" aria-selected="${ui.tab === id}" class="tabBtn ${ui.tab === id ? "on" : ""}" data-uitab="${id}">${label}${badge ? ` <span class="badge">${badge}</span>` : ""}</button>`;
  app.innerHTML = `
  <div class="pinned ${preference("focus")?"focused":""}">
  <header>
    <img class="logo" src="/logo.png" alt="AIDE" />
    <strong class="srOnly">AIDE</strong>
    <select id="picker" aria-label="Project">
      ${ui.projects.map((p) => `<option value="${p.slug}" ${p.slug === ui.current.slug ? "selected" : ""}>${esc(p.name)}${p.ok ? "" : " ⚠"}</option>`).join("")}
      <option value="+existing" ${ui.invokeFn ? "" : "disabled"}>+ Add existing project</option>
      <option value="+new" ${ui.invokeFn ? "" : "disabled"}>+ New project</option>
    </select>
    ${ui.project.milestones.length ? `<select id="milestone" aria-label="Milestone">
      <option value="${todoView}" ${ui.viewing===todoView?"selected":""}>TODO.md</option>
      <option value="" ${ui.viewing === null ? "selected" : ""}>Current${ui.project.current_milestone ? ` (M${ui.project.current_milestone})` : ""}</option>
      ${ui.project.milestones.map((m) => `<option value="${m.n}" ${ui.viewing === m.n ? "selected" : ""}>${esc(m.label)}${m.current ? " · current" : ""}</option>`).join("")}
    </select>` : ""}
    <button id="addMilestones">+ Add milestone</button>
    <div class="headerNow"><span class="label">NOW</span> ${esc(nowText(ui.jobs))}</div>
    <button id="focusMode" aria-pressed="${preference("focus")}">${preference("focus")?"Exit focus":"Focus"}</button>
    <button id="resumeNote" aria-expanded="${!!readLocal<string>(projectKey(ui.current.slug,"leftOff"))}">Where I left off</button>
    <button id="operationHistory">History &amp; Undo</button>
    <button id="provenanceVerify">Verify provenance</button>
    <span class="timer" id="timer" title="Session">00:00</span>
    <button id="bellBtn" aria-label="Notifications" aria-expanded="${ui.bellOpen}">Notifications${unreadCount(ui.notifications) ? ` <span class="badge bellBadge">${unreadCount(ui.notifications)}</span>` : ""}</button>
  </header>
  ${notificationPanel()}
  <section class="strip">

    <div class="next"><div class="label">NEXT · ${ui.project.done}/${ui.project.total} · ${esc(ui.project.source_label)}${ui.project.readonly_browse ? " · checkboxes only" : ""}</div>
    <div class="nextText">${preference("focus") && ui.project.next ? compactNext(taskTitle(ui.project.next)) : nextSummary(taskTitle(ui.project.next ?? "All clear"))}</div></div>
    <div class="btns">
      <button id="doneBtn" title="Done (Alt+D)" ${!ui.project.next || ui.project.readonly_browse ? "disabled" : ""}>✓ Done</button>
      <button id="skipBtn" title="Skip (Alt+S)" ${!ui.project.next || ui.project.readonly_browse ? "disabled" : ""}>Skip ↓</button>
      ${ui.undoTaskKey===taskKey()?'<button id="undoTask">Undo task</button>':""}
    </div>
  </section>
  <div id="leftOffRow" hidden><label>Where I left off <textarea id="leftOffText" rows="2">${esc(readLocal<string>(projectKey(ui.current.slug,"leftOff"))??"")}</textarea></label><button id="clearLeft">Clear</button><button id="hideLeft">Close</button></div>
  <div class="captureRow">
    <select id="captureDestination" aria-label="Quick capture destination">
      <option value="task">Task</option><option value="note">Note</option>
      <option value="snippet">Snippet</option><option value="outgoing">Outgoing handoff</option>
    </select>
    <input id="capture" aria-label="Quick capture" placeholder="Quick capture → Project tasks (Enter · Ctrl+K)" value="${esc(captureText)}" />
    <button id="captureBtn">Capture</button>
  </div>
  ${ui.loading ? `<p class="status loading" role="status" aria-live="polite"><span class="spinner" aria-hidden="true"></span>${esc(ui.loading)}</p>` : ""}
  ${ui.lastUndo ? `<p class="toast toast-success undoBanner" role="status">${esc(ui.lastUndo.label)} <button class="mini" id="undoBtn">Undo</button> <button class="mini" id="undoClose" aria-label="Dismiss Undo">✕</button></p>` : ""}
  ${ui.toast ? `<p class="toast toast-${ui.toast.kind}" role="${ui.toast.kind === "error" ? "alert" : "status"}">${esc(ui.toast.text)} <button class="mini" id="toastClose" aria-label="Dismiss">✕</button></p>` : ""}
  ${ui.current.errors.length ? `<p class="err">${ui.current.errors.map(esc).join("<br>")}</p>` : ""}
  ${ui.current.warnings.length ? `<p class="warn">${ui.current.warnings.map(esc).join("<br>")}</p>` : ""}
  <nav class="tabs" role="tablist">
    ${tabBtn("checklist", "Checklist", `${ui.project.done}/${ui.project.total}`)}
    ${tabBtn("files", "Files")}
    ${tabBtn("snippets", "Snippets", String(availableSnippets().length))}

    ${tabBtn("shared", "Shared", ui.mail.incoming ? String(ui.mail.incoming) : "")}
    ${tabBtn("actions", "Actions", runningJobs(ui.jobs).length ? `${runningJobs(ui.jobs).length} running` : "")}
    ${tabBtn("settings", "Settings")}
  </nav>
  </div>
  <main class="panel ${ui.tab === "checklist" ? "taskPanel" : ""}" ${ui.loading ? `aria-busy="true"` : ""}>${panelHtml()}</main>
  ${ui.tab === "checklist" ? `<footer class="taskSummary">
    <span>☷ &nbsp; ${ui.project.total} total</span><span>${ui.project.done} done</span><span>${ui.project.total - ui.project.done} remaining</span>
    <span>AIDE v${APP_VERSION}</span>
  </footer>` : ""}${modalPreviewHtml()}${ctxMenuHtml()}`;
  tick();
  restorePreview(activeEditor, oldEditorKey, oldPaneKey, paneScroll);
  bindNavigation();
  bindChecklist();
  bindHeader();
  bindDocuments();
  bindShared(mailScroll);
  rememberPlace();
  bindFiles(fileScroll);
  bindFileMenu();
  app.querySelector<HTMLButtonElement>("#operationHistory")!.onclick = openHistory;
  app.querySelector<HTMLButtonElement>("#provenanceVerify")!.onclick = openProvenance;
  bindSettings();
  bindPreview();
  bindNotifications();
  bindActions();
  bindSnippets();
}

const started = Date.now();

export function tick() {
  const el = document.querySelector("#timer");
  if (!el) return;
  const s = Math.floor((Date.now() - started) / 1000);
  el.textContent = `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
}

function bindHeader() {
  const pinned = app.querySelector<HTMLElement>(".pinned")!;
  const focusMode = app.querySelector<HTMLButtonElement>("#focusMode")!;
  focusMode.onclick=()=>{
    const active = !preference("focus");
    writeLocal(projectKey(ui.current.slug,"focus"),active);
    pinned.classList.toggle("focused",active);
    focusMode.textContent=active?"Exit focus":"Focus";
    focusMode.setAttribute("aria-pressed",String(active));
    const next=pinned.querySelector<HTMLElement>(".nextText")!;
    next.innerHTML=active && ui.project.next ? compactNext(taskTitle(ui.project.next)) : nextSummary(taskTitle(ui.project.next ?? "All clear"));
  };
  const noteKey=projectKey(ui.current.slug,"leftOff");
  const noteButton=app.querySelector<HTMLButtonElement>("#resumeNote")!;
  const noteRow=app.querySelector<HTMLElement>("#leftOffRow")!;
  const noteField=app.querySelector<HTMLTextAreaElement>("#leftOffText")!;
  function showNote(show:boolean) {
    noteRow.hidden=!show;
    noteButton.setAttribute("aria-expanded",String(show));
    if(show) noteField.focus();
    else noteButton.focus();
  }
  noteRow.hidden=!ui.noteVisible;
  noteButton.setAttribute("aria-expanded",String(ui.noteVisible));
  noteButton.onclick=()=>{ui.noteVisible=noteRow.hidden; showNote(ui.noteVisible);};
  noteField.oninput=()=>{
    if(!writeLocal(noteKey,noteField.value||null)) noteField.setCustomValidity("Unable to save locally.");
    else noteField.setCustomValidity("");
    if(!noteField.validity.valid) noteField.reportValidity();
  };
  app.querySelector<HTMLButtonElement>("#clearLeft")!.onclick=()=>{
    noteField.value="";
    writeLocal(noteKey,null);
    noteField.focus();
  };
  app.querySelector<HTMLButtonElement>("#hideLeft")!.onclick=()=>{ui.noteVisible=false; showNote(false);};
  noteField.onkeydown=e=>{if(e.key==="Escape"){e.stopPropagation(); ui.noteVisible=false; showNote(false);}};
  bindCapture(pinned);
}
