import { app, createDialog, esc } from "./dom";
import { setToast } from "./notifications";
import { refresh } from "../core/navigation";
import { render } from "../core/render";
import { demoState, ui } from "../core/state";
import { outgoingWorkspace } from "../features/shared";
import { newHandoff } from "../handoff";
import { applyCapture } from "../lib/checklist";
import { projectKey, readLocal, writeLocal } from "../lib/resume";
import { parseTags } from "../lib/snippets";

const pendingCaptures=new Set<string>();

function captureEditor(kind:"note"|"snippet",text:string,saved:()=>void) {
  const slug=ui.current.slug;
  const note=kind==="note";
  const key=projectKey(slug,"capture-editor/"+kind);
  const previous=readLocal<{seed:string;title:string;body:string;tags:string}>(key);
  const recovered=previous?.seed===text?previous:null;
  const dialog=createDialog("handoff jobForm captureEditor");
  dialog.setAttribute("aria-labelledby","captureHeading");
  dialog.innerHTML=`<form><h2 id="captureHeading">${note?"New note":"New snippet"}</h2>
    <span class="muted">${esc(ui.current.name)} · ${note?"drafts/ · Markdown":"Project snippet"}</span>
    <label>Title<input name="title" required autofocus /></label>
    ${note?"":'<label>Tags (comma separated)<input name="tags"></label>'}
    <label>${note?"Markdown":"Snippet body"}<textarea name="body" required rows="9"></textarea></label>
    <output role="alert"></output>
    <div class="handoffFoot"><button type="button">Cancel</button>
    <button type="submit" class="mini on">${note?"Save note":"Save snippet"}</button></div></form>`;
  document.body.append(dialog);
  const form=dialog.querySelector("form")!;
  const title=form.querySelector("input")!;
  const body=form.querySelector("textarea")!;
  const tags=form.querySelector<HTMLInputElement>("[name=tags]");
  const output=form.querySelector("output")!;
  const cancel=form.querySelector("button")!;
  const submit=form.querySelector<HTMLButtonElement>("[type=submit]")!;
  title.value=recovered?.title ?? "";
  body.value=recovered?.body ?? text;
  if(tags)tags.value=recovered?.tags ?? "";
  form.oninput=()=>{
    output.textContent=writeLocal(key,{seed:text,title:title.value,body:body.value,tags:tags?.value??""})
      ? "" : "Draft storage full. Copy your edits before closing.";
  };
  cancel.onclick=()=>dialog.close();
  dialog.oncancel=e=>{if(submit.disabled)e.preventDefault();};
  form.onsubmit=async e=>{
    e.preventDefault();
    if(submit.disabled || ui.current.slug!==slug)return;
    if(!title.value.trim() || !body.value.trim()){output.textContent="Enter a title and body.";return;}
    if(!ui.invokeFn){output.textContent="Open AIDE desktop to save.";return;}
    const invoke=ui.invokeFn;
    const fields={title:title.value.trim(),body:body.value};
    const controls=form.querySelectorAll<HTMLInputElement|HTMLTextAreaElement|HTMLButtonElement>("input,textarea,button");
    controls.forEach(c=>c.disabled=true);
    try {
      let message="Project snippet saved.";
      if(note){
        const filename=await invoke("capture_note",{slug,...fields});
        message="Saved drafts/"+filename;
      } else {
        const updated=await invoke("snippets_save",{...fields,tags:parseTags(tags!.value),project:slug});
        if(ui.current.slug===slug) ui.snippets=updated;
      }
      writeLocal(key,null);
      saved();
      dialog.close();
      if(ui.current.slug===slug){setToast(message,"success");render();}
    } catch(error){
      controls.forEach(c=>c.disabled=false);
      output.textContent=String(error);
      submit.focus();
    }
  };
  dialog.showModal();
}

export function openCapture() {
  app.querySelector(".pinned")?.classList.add("showCapture");
  app.querySelector<HTMLInputElement>("#capture")?.focus();
}

export function bindCapture(pinned: HTMLElement) {
  pinned.querySelector(".captureRow")!.addEventListener("focusout",()=>{
    requestAnimationFrame(()=>{if(!pinned.querySelector(".captureRow :focus")) pinned.classList.remove("showCapture");});
  });
  const capture = app.querySelector<HTMLInputElement>("#capture")!;
  const destination = app.querySelector<HTMLSelectElement>("#captureDestination")!;
  const captureButton=app.querySelector<HTMLButtonElement>("#captureBtn")!;
  const slugAtCapture=ui.current.slug;
  const captureKey=projectKey(slugAtCapture,"capture");
  const destinationKey=projectKey(slugAtCapture,"captureDestination");
  capture.value=readLocal<string>(captureKey) ?? "";
  destination.value=capture.value ? readLocal<string>(destinationKey) ?? "task" : "task";
  function updateCapture() {
    const task=destination.value==="task";
    capture.placeholder=task?"Quick capture → Project tasks (Enter · Ctrl+K)":"Quick capture · Enter to open editor";
    captureButton.textContent=task?"Capture":"Continue";
    captureButton.disabled=pendingCaptures.has(slugAtCapture);
  }
  updateCapture();
  destination.onchange=()=>{
    writeLocal(destinationKey,destination.value);
    updateCapture();
  };
  capture.oninput=()=>{
    writeLocal(captureKey,capture.value || null);
    if(!capture.value){destination.value="task";writeLocal(destinationKey,null);updateCapture();}
  };
  const doCapture=async()=>{
    const text=capture.value;
    if(!text.trim() || pendingCaptures.has(slugAtCapture))return;
    writeLocal(captureKey,text);
    writeLocal(destinationKey,destination.value);
    const kind=destination.value;
    const saved=()=>{
      if(readLocal<string>(captureKey)===text)writeLocal(captureKey,null);
      if(ui.current.slug!==slugAtCapture)return;
      const field=app.querySelector<HTMLInputElement>("#capture");
      if(field && field.value!==text)return;
      if(field)field.value="";
      const selector=app.querySelector<HTMLSelectElement>("#captureDestination");
      if(selector)selector.value="task";
      writeLocal(destinationKey,null);
      destination.value="task";
      updateCapture();
    };
    if(kind==="note" || kind==="snippet"){captureEditor(kind,text,saved);return;}
    if(kind==="outgoing"){
      newHandoff(outgoingWorkspace(),undefined,{text,saved});
      return;
    }
    pendingCaptures.add(slugAtCapture);
    updateCapture();
    try {
      if(ui.invokeFn){
        const result=await ui.invokeFn("quick_capture",{slug:slugAtCapture,text});
        saved();
        if(ui.current.slug!==slugAtCapture)return;
        if(ui.viewing===null) ui.project=result;
        else await refresh();
      } else {
        const updated=applyCapture(ui.demoMd,text);
        if(updated===null)return;
        ui.demoMd=updated;
        ui.project=demoState(ui.current.slug, ui.demoMd, ui.viewing);
        saved();
      }
      if(ui.current.slug===slugAtCapture)setToast("Task saved in project checklist","success");
    } catch(error){
      if(ui.current.slug===slugAtCapture)setToast(String(error),"error");
    } finally {
      pendingCaptures.delete(slugAtCapture);
      if(ui.current.slug===slugAtCapture){
        const focused=document.activeElement?.id==="capture";
        render();
        if(focused)openCapture();
      }
    }
  };
  captureButton.onclick=()=>void doCapture();
  capture.onkeydown=e=>{if(e.key==="Enter" && !e.isComposing){e.preventDefault();void doCapture();}};
}
