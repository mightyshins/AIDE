import { app, createDialog, esc } from "../components/dom";
import { setToast } from "../components/notifications";
import { refresh } from "../core/navigation";
import { render } from "../core/render";
import { demoState, ui } from "../core/state";
import { type TaskView } from "../core/types";
import { applyDone, applySkip, parseChecklist } from "../lib/checklist";
import { projectKey, readLocal, writeLocal } from "../lib/resume";
import { linkedTask, taskTitle } from "../services/documents";

export function finishTask(skip:boolean, args:Record<string,unknown>, demo:()=>string|null) {
  if (!ui.invokeFn) return act(skip ? "checklist_skip" : "checklist_done", args, demo);
  const index=ui.project.items.findIndex(item=>!item.done);
  if(index>=0) return changeTask(skip?"skip":"toggle",index);
}

async function act(cmd: string, args: Record<string, unknown>, demo: () => string | null) {
  try {
    if (ui.invokeFn) {
      const updated = await ui.invokeFn(cmd, args);
      if (cmd === "quick_capture" && typeof args.slug === "string") {
        const key = projectKey(args.slug, "capture");
        if (readLocal<string>(key) === args.text) writeLocal(key, null);
      }
      if (args.slug !== ui.current.slug) return;
      ui.project = updated;
    }
    else {
      const out = demo();
      if (out === null) { setToast("Nothing to do there."); render(); return; }
      ui.demoMd = out; ui.project = demoState(ui.current.slug, ui.demoMd, ui.viewing);
    }
    setToast("");
  } catch (e) { setToast(String(e), "error"); }
  render();
}

function taskKey() { return projectKey(ui.current.slug, "tasks/"+ui.project.source_label); }

function taskView() {
  return readLocal<TaskView>(taskKey()) ?? { filter:"Open", query:"", top:0 };
}

function taskRows(view:TaskView) {
  const next = ui.project.items.findIndex(t => !t.done);
  let group = -1;
  return ui.project.items.map((item,index) => {
    if (view.filter !== "All" && item.done !== (view.filter === "Completed")) return "";
    if (!(taskTitle(item.text)+" "+(item.section ?? "")).toLowerCase().includes(view.query.toLowerCase())) return "";
    const heading = group !== item.group && item.section ? `<li class="taskHeading"><strong>${esc(item.section)}</strong></li>` : "";
    group = item.group ?? 0;
    return `${heading}<li data-row="${index}" draggable="${!ui.project.readonly_browse && !!ui.invokeFn}" class="${item.done ? "doneItem" : ""} ${next===index?"taskNext":""}">
      <label style="padding-inline-start:${Math.min(item.depth??0,20)}ch"><input type="checkbox" data-task="${index}" ${item.done?"checked":""}>
      ${index===next?'<strong>NEXT</strong>':""}<span>${esc(taskTitle(item.text))}</span></label>${linkedTask(item.text)}
      ${ui.project.readonly_browse || !ui.invokeFn ? "" : `<button class="mini" data-options="${index}" aria-label="Options for ${esc(taskTitle(item.text))}">⋯</button>`}</li>`;
  }).join("") || '<li role="status">No matching tasks</li>';
}

function taskPanel() {
  const view = taskView();
  return `<div class="chips taskBar"><strong>${ui.project.total-ui.project.done} remaining</strong>
    ${["Open","Completed","All"].map(f=>`<button class="chip" data-filter-task="${f}" aria-pressed="${view.filter===f}">${f}</button>`).join("")}
    <input type="search" id="taskQuery" aria-label="Search tasks" placeholder="Search tasks" value="${esc(view.query)}">
    ${ui.undoTaskKey===taskKey()?'<button id="undoTask">Undo</button>':""}</div>
    <ul class="rows taskList">${taskRows(view)}</ul>`;
}

async function changeTask(op:string,index:number,target:number|null=null,title="") {
  if (!ui.invokeFn || (ui.project.readonly_browse && op !== "toggle" && op !== "undo")) return;
  const key = taskKey();
  const slug = ui.current.slug;
  const milestone = ui.viewing;
  const version = ui.project.revision;
  try {
    const result = await ui.invokeFn("task_change",{slug,milestone,source:ui.project.source_label,version,op,index,target,title});
    ui.undoTaskKey = op==="undo" ? "" : key;
    if (ui.current.slug!==slug || ui.viewing!==milestone) return;
    ui.project = result;
    setToast("");
  } catch(e) {
    if (ui.current.slug!==slug || ui.viewing!==milestone) return;
    setToast(String(e),"error");
    await refresh();
  }
  render();
  const list = app.querySelector(".taskList");
  const focus = list?.querySelector<HTMLInputElement>(`[data-task="${index}"]`) ??
    Array.from(list?.querySelectorAll<HTMLInputElement>("[data-task]") ?? []).find(b=>Number(b.dataset.task)>index) ??
    list?.querySelector("input") ?? app.querySelector<HTMLInputElement>("#taskQuery");
  focus?.focus({preventScroll:true});
}

function taskMenu(index:number) {
  const item = ui.project.items[index];
  const dialog = createDialog("taskMenu");
  dialog.innerHTML=`<form method="dialog"><label>Edit task<input required value="${esc(taskTitle(item.text))}"></label>
    <div class="chips"><button value="edit">Save</button>
    ${item.done?"":'<button value="next" formnovalidate>Make next</button><button value="defer" formnovalidate>Defer to end</button>'}
    <button value="up" formnovalidate>Move up</button><button value="down" formnovalidate>Move down</button>
    <button value="remove" formnovalidate>Remove</button><button value="" formnovalidate>Cancel</button></div></form>`;
  app.append(dialog);
  dialog.onclose=()=>{
    const op=dialog.returnValue;
    const title=dialog.querySelector("input")!.value + item.text.slice(taskTitle(item.text).length);
    if (!op) return;
    if (op==="up" || op==="down") {
      const step=op==="up"?-1:1;
      let target=index+step;
      while(ui.project.items[target] && (ui.project.items[target].depth??0)>(item.depth??0)) target+=step;
      void changeTask("move",index,target,title);
    } else void changeTask(op,index,null,title);
  };
  dialog.showModal();
}

function bindTasks() {
  const list=app.querySelector<HTMLElement>(".taskList");
  if (!list) return;
  const key=taskKey();
  const view=taskView();
  list.scrollTop=view.top;
  list.onscroll=()=>{view.top=list.scrollTop; writeLocal(key,view);};
  function updateRows() {
    view.top=0;
    writeLocal(key,view);
    if (list) {list.innerHTML=taskRows(view); list.scrollTop=0;}
  }
  app.querySelectorAll<HTMLButtonElement>("[data-filter-task]").forEach(button=>button.onclick=()=>{
    view.filter=button.dataset.filterTask!;
    app.querySelectorAll("[data-filter-task]").forEach(b=>b.setAttribute("aria-pressed",String(b===button)));
    updateRows();
  });
  const query=app.querySelector<HTMLInputElement>("#taskQuery")!;
  query.oninput=()=>{view.query=query.value; updateRows();};
  const undo=app.querySelector<HTMLButtonElement>("#undoTask");
  if(undo) undo.onclick=()=>void changeTask("undo",0);
  list.onchange=event=>{
    const box=event.target as HTMLInputElement;
    const index=Number(box.dataset.task);
    if(ui.invokeFn) void changeTask("toggle",index);
    else void act("checklist_toggle",{},()=>{
      const lines=ui.demoMd.split("\n");
      const line=parseChecklist(ui.demoMd)[index].line;
      lines[line]=lines[line].replace(/\[[ xX]?\]/,box.checked?"[x]":"[ ]");
      return lines.join("\n");
    });
  };
  const rowOf=(event:Event)=>(event.target as HTMLElement).closest<HTMLElement>("[data-row]");
  list.onclick=e=>{
    const button=(e.target as HTMLElement).closest<HTMLElement>("[data-options]");
    if(button) taskMenu(Number(button.dataset.options));
  };
  list.oncontextmenu=e=>{
    const row=rowOf(e);
    if(row && !ui.project.readonly_browse && ui.invokeFn){e.preventDefault(); taskMenu(Number(row.dataset.row));}
  };
  list.ondragstart=e=>{
    const row=rowOf(e);
    if(row) {ui.movingTask=Number(row.dataset.row); e.dataTransfer?.setData("text/plain",row.dataset.row!);}
  };
  list.ondragover=e=>{
    if(ui.movingTask===null) return;
    e.preventDefault();
    list.querySelector(".taskDrop")?.classList.remove("taskDrop");
    rowOf(e)?.classList.add("taskDrop");
  };
  list.ondragend=()=>{ui.movingTask=null; list.querySelector(".taskDrop")?.classList.remove("taskDrop");};
  list.ondrop=e=>{
    if(ui.movingTask===null) return;
    e.preventDefault();
    const row=rowOf(e);
    if(row) void changeTask("move",ui.movingTask,Number(row.dataset.row));
    ui.movingTask=null;
  };
}

export function checklistPanel(): string {
  return `
      ${ui.project.note ? `<p class="status">${esc(ui.project.note)}</p>` : ""}
      ${taskPanel()}`;
}

export function bindChecklist() {
  document.querySelector<HTMLButtonElement>("#doneBtn")!.onclick = () =>
    finishTask(false, { slug: ui.current.slug, milestone: ui.viewing }, () => applyDone(ui.demoMd));
  document.querySelector<HTMLButtonElement>("#skipBtn")!.onclick = () =>
    finishTask(true, { slug: ui.current.slug, milestone: ui.viewing }, () => applySkip(ui.demoMd));
  bindTasks();
  const taskDetails = app.querySelector<HTMLDetailsElement>("#taskDetails");
  if (taskDetails) taskDetails.ontoggle = () => {
    if (taskDetails.isConnected) {
      ui.expandedTask = taskDetails.open ? ui.project.next ?? "" : "";
      writeLocal(projectKey(ui.current.slug, "next"), ui.expandedTask);
    }
  };
}
