import { app, createDialog, esc } from "../components/dom";
import { setToast } from "../components/notifications";
import { allowPreviewChange, showPreview } from "../components/preview";
import { displayTab, refresh, rememberPlace } from "../core/navigation";
import { render } from "../core/render";
import { todoView, ui } from "../core/state";
import { type DocumentRef, type FileEntry, type UiTab } from "../core/types";
import { outgoingWorkspace } from "../features/shared";
import { newHandoff } from "../handoff";
import { SHARED_FOLDERS, isSharedFolder } from "../lib/files";
import { projectKey, writeLocal } from "../lib/resume";
import { bookmarks, documentRef, recordDocument, sameDocument, visibleBookmarks } from "./bookmarks";
import { loadTabFiles } from "./listings";

export function taskTitle(text:string) { return text.replace(/ \[Open document\]\(aide-doc:[^)]+\)$/, ""); }

export function linkedTask(text:string) {
  const match=text.match(/^(.*) \[Open document\]\(aide-doc:([^)]*)\)$/);
  if(!match) return "";
  return `<button class="mini" data-document="${esc(match[2])}">Open document</button>`;
}

function documentToken(doc:DocumentRef) {
  return encodeURIComponent(JSON.stringify(doc)).replace(/\(/g,"%28").replace(/\)/g,"%29");
}

async function openDocument(doc:DocumentRef) {
  if(!(await allowPreviewChange())) return;
  const slug=ui.current.slug;
  try {
    if(doc.slug!==slug || typeof doc.name!=="string" || typeof doc.subdir!=="string") throw Error("Document belongs to another project or link is invalid.");
    const files=doc.kind==="tab";
    if(files ? !ui.project.tabs.some(t=>t.name===doc.folder && t.exists) : doc.kind!=="shared" || !isSharedFolder(doc.folder))
      throw Error("The linked folder is unavailable.");
    const sourceTab=ui.tab;
    const entries:FileEntry[]=ui.invokeFn ? await ui.invokeFn(files?"list_tab_files":"list_shared",files?
      {slug,tab:doc.folder,subdir:doc.subdir}:{slug,folder:doc.folder}) : [];
    if(slug!==ui.current.slug) return;
    if(ui.tab!==sourceTab)return;
    if(!entries.some(f=>!f.is_dir && f.name===doc.name)) throw Error("File moved or missing: "+doc.name);
    rememberPlace();
    ui.folderQuery=""; ui.mailFilter="All";
    if(files) { ui.fileTab=doc.folder; ui.fileSubdir=doc.subdir; ui.paneHidden=false; }
    else if(isSharedFolder(doc.folder)) ui.sharedFolder=doc.folder;
    const tab:UiTab=files?"files":"shared";
    await displayTab(tab);
    if(ui.current.slug===slug && (ui.tab as UiTab)===tab && (files?ui.fileTab===doc.folder && ui.fileSubdir===doc.subdir:ui.sharedFolder===doc.folder))
      await showPreview(doc.kind,doc.name);
  } catch(error) {
    if(ui.current.slug===slug){setToast(String(error)+" The task is preserved.","error");render();}
  }
}

async function openOriginal(name:string) {
  const slug=ui.current.slug;
  if(!ui.invokeFn || !(await allowPreviewChange())) return;
  try {
    const matches:DocumentRef[]=[];
    for(const folder of SHARED_FOLDERS.filter(f=>!f.startsWith("outgoing"))) {
      const entries:FileEntry[]=await ui.invokeFn("list_shared",{slug,folder});
      if(slug!==ui.current.slug)return;
      if(entries.some(f=>!f.is_dir && f.name===name)) matches.push({slug,kind:"shared",folder,subdir:"",name});
    }
    if(matches.length===1) await openDocument(matches[0]);
    else if(matches.length) documentShelf("Choose original",matches);
    else {setToast("Original unavailable: "+name,"error");render();}
  } catch(error){if(ui.current.slug===slug){setToast(String(error),"error");render();}}
}

export function bindDocuments() {
  const query=app.querySelector<HTMLInputElement>("#folderQuery");
  if(query) query.oninput=()=>{
    ui.folderQuery=query.value;
    const pos=query.selectionStart;
    render();
    const next=app.querySelector<HTMLInputElement>("#folderQuery");
    next?.focus({preventScroll:true});
    next?.setSelectionRange(pos,pos);
  };
  app.querySelectorAll<HTMLButtonElement>("[data-crumb]").forEach(b=>b.onclick=async ()=>{
    if(!(await allowPreviewChange()))return;
    ui.fileSubdir=ui.fileSubdir.split("/").slice(0,Number(b.dataset.crumb)).join("/");
    ui.folderQuery=""; void loadTabFiles();
  });
  app.querySelectorAll<HTMLButtonElement>("[data-shelf]").forEach(b=>b.onclick=()=>documentShelf(b.dataset.shelf!));
  app.querySelectorAll<HTMLButtonElement>("[data-pin-doc]").forEach(b=>b.onclick=()=>{
    recordDocument(documentRef("tab",b.dataset.pinDoc!),"Pinned");
    render();
    Array.from(app.querySelectorAll<HTMLButtonElement>("[data-pin-doc]")).find(x=>x.dataset.pinDoc===b.dataset.pinDoc)?.focus();
  });
  app.querySelectorAll<HTMLButtonElement>("[data-add-doc]").forEach(b=>b.onclick=()=>{
    captureDocument(documentRef(ui.tab==="files"?"tab":"shared",b.dataset.addDoc!));
  });
  app.querySelectorAll<HTMLButtonElement>("[data-mail-filter]").forEach(b=>b.onclick=()=>{
    ui.mailFilter=b.dataset.mailFilter!;
    render();
    app.querySelector<HTMLButtonElement>('[data-mail-filter][aria-pressed="true"]')?.focus();
  });
  app.querySelectorAll<HTMLButtonElement>("[data-thread]").forEach(b=>b.onclick=()=>{
    void openDocument({...documentRef("shared",b.dataset.message!),folder:b.dataset.thread!});
  });
  app.querySelectorAll<HTMLButtonElement>("[data-original]").forEach(b=>b.onclick=()=>void openOriginal(b.dataset.original!));
  const compose=app.querySelector<HTMLButtonElement>("[data-compose-draft]");
  if(compose) compose.onclick=()=>newHandoff(outgoingWorkspace());
  const tasks=app.querySelector<HTMLElement>(".taskList");
  tasks?.addEventListener("click",event=>{
    const button=(event.target as HTMLElement).closest<HTMLButtonElement>("[data-document]");
    if(!button)return;
    try {void openDocument(JSON.parse(decodeURIComponent(button.dataset.document!)));}
    catch {setToast("Invalid document link. Task preserved.","error");render();}
  });
}

function documentShelf(group:string,docs=visibleBookmarks(group)) {
  const dialog=createDialog("taskMenu");
  const canRemove=group==="Pinned" || group==="Recent";
  dialog.innerHTML=`<h2>${group}</h2><ul class="rows">${docs.map((doc,i)=>`<li><button class="linkBtn" data-saved-doc="${i}">${esc([doc.folder,doc.subdir,doc.name].filter(Boolean).join(" / "))}</button>
    ${canRemove?`<button class="mini" data-forget="${i}">Remove</button>`:""}</li>`).join("") || "<li>No files yet</li>"}</ul><button>Close</button>`;
  app.append(dialog);
  dialog.onclick=e=>{
    const b=(e.target as HTMLElement).closest("button");
    if(!b)return;
    dialog.close();
    if(b.dataset.savedDoc) void openDocument(docs[Number(b.dataset.savedDoc)]);
    if(b.dataset.forget){
      const removed = docs[Number(b.dataset.forget)];
      writeLocal(projectKey(ui.current.slug,group), bookmarks(group).filter(doc => !sameDocument(doc,removed)));
      render();
    }
  };
  dialog.showModal();
}

function captureDocument(doc:DocumentRef) {
  const dialog=createDialog("taskMenu");
  dialog.innerHTML=`<form><label>Task in project checklist<input required value="Review ${esc(doc.name)}"></label>
    <p>${esc(doc.name)}</p><button type="submit">Create task</button> <button type="button">Cancel</button><output role="alert"></output></form>`;
  app.append(dialog);
  dialog.querySelector<HTMLButtonElement>('[type="button"]')!.onclick=()=>dialog.close();
  dialog.querySelector("form")!.onsubmit=async event=>{
    event.preventDefault();
    const title=dialog.querySelector("input")!.value.trim();
    if(!title || !ui.invokeFn || ui.current.slug!==doc.slug) return;
    const submit=dialog.querySelector<HTMLButtonElement>('[type="submit"]')!;
    submit.disabled=true;
    try {
      const text=title+" [Open document](aide-doc:"+documentToken(doc)+")";
      const result=await ui.invokeFn("quick_capture",{slug:doc.slug,text});
      dialog.close();
      if(ui.current.slug!==doc.slug)return;
      if(ui.viewing===null && result.source_label===ui.project.source_label) ui.project=result;
      else if(ui.viewing===todoView) await refresh();
      setToast("Task saved in project checklist · Capture","success"); render();
    } catch(error){submit.disabled=false; dialog.querySelector("output")!.textContent=String(error);}
  };
  dialog.showModal();
}
