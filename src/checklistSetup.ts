type ChecklistOverview={selected:string;files:(string|null)[]};
type ReviewTask={line:number;done:boolean;title:string};
function reviewRows(md:string|null):ReviewTask[] {
  const rows:ReviewTask[]=[];
  (md??"").split(/\r?\n/).forEach((line,index)=>{
    const match=line.match(/^\s*- \[\s*([xX]?)\s*\](.*)$/);
    if(match)rows.push({line:index,done:!!match[1],title:match[2].trim()});
  });
  return rows;
}
export async function reviewChecklist(slug:string, invoke:(cmd:string,args:Record<string,unknown>)=>Promise<any>, saved:()=>Promise<void>) {
  const plan:ChecklistOverview=await invoke("checklist_options",{slug});
  const paths=["TODO.md","AIDE/TODO.md"];
  const tasks=plan.files.map(reviewRows);
  const dialog=document.createElement("dialog");
  dialog.className="handoff checklistSetup";
  dialog.setAttribute("aria-labelledby","chooseTodoTitle");
  dialog.innerHTML=`<form><h2 id="chooseTodoTitle">Project checklist</h2>
    <p>Tasks and Quick Capture use the selected file. Milestones stay in their own folder.</p>
    <label>Save tasks to<select required></select></label>
    <details><summary>Preview both files</summary></details>
    <label><input type="checkbox" name="importTasks"> Review tasks to import from the other file</label>
    <div class="reviewTasks"></div><p>Only selected task titles and checkmarks are imported. The source stays in place. Existing files get a backup before changes.</p>
    <output role="alert"></output><div class="handoffFoot"><button type="button">Cancel</button><button type="submit">Save choice</button></div></form>`;
  const form=dialog.querySelector("form")!;
  const select=form.querySelector("select")!;
  const toggle=form.querySelector("input")!;
  const list=form.querySelector<HTMLElement>(".reviewTasks")!;
  const output=form.querySelector("output")!;
  paths.forEach((path,i)=>{
    select.add(new Option(path+" · "+(plan.files[i]===null?"Create":tasks[i].length+" tasks"),path));
    const pre=document.createElement("pre");
    pre.textContent=path+"\n"+(plan.files[i]??"Missing");
    form.querySelector("details")!.append(pre);
  });
  select.value=plan.selected;
  if(!select.value)select.add(new Option("Choose a destination","",false,true),0);
  function draw(){
    list.replaceChildren();
    output.textContent="";
    const dest=paths.indexOf(select.value);
    toggle.disabled=dest<0 || !tasks[1-dest].length;
    if(toggle.disabled || !toggle.checked)return;
    const groups=new Map<string,number[]>();
    const normalize=(s:string)=>s.replace(/[A-Z]/g,c=>c.toLowerCase());
    tasks[1-dest].forEach((task,i)=>{
      const key=normalize(task.title);
      if(!groups.has(key))groups.set(key,[]);
      groups.get(key)!.push(i);
    });
    for(const [key,indices] of groups){
      const source=tasks[1-dest][indices[0]];
      const matches=tasks[dest].filter(t=>normalize(t.title)===key);
      const marks=new Set([...indices.map(i=>tasks[1-dest][i].done),...matches.map(t=>t.done)]);
      const row=document.createElement("label");
      const choice=document.createElement("select");
      choice.dataset.indices=indices.join(",");
      choice.dataset.lines=matches.map(t=>t.line).join(",");
      choice.dataset.title=source.title;
      row.textContent=source.title+" · "+(matches.length?"Already present":source.done?"Completed":"Open")+
        (indices.length>1?" · "+indices.length+" source copies":"");
      choice.add(new Option(matches.length?"Keep destination":"Skip","skip"));
      if(marks.size>1){
        row.append(" · Conflicting checkmarks");
        choice.add(new Option("Choose how to resolve…",""),0);
        choice.required=true;
        choice.value="";
        choice.add(new Option("Mark completed","done"));
        choice.add(new Option("Mark open","open"));
      } else if(!matches.length){
        choice.add(new Option("Import",source.done?"done":"open"));
        choice.selectedIndex=1;
      }
      row.append(choice);list.append(row);
    }
  }
  select.onchange=()=>{toggle.checked=false;draw();};
  toggle.onchange=draw;
  draw();
  const cancel=form.querySelector("button")!;
  cancel.onclick=()=>dialog.close();
  dialog.onclose=()=>dialog.remove();
  dialog.oncancel=e=>{if(cancel.disabled)e.preventDefault();};
  form.onsubmit=async e=>{
    e.preventDefault();
    if(cancel.disabled)return;
    const imports:number[]=[];
    const decisions:Record<string,boolean>={};
    list.querySelectorAll("select").forEach(field=>{
      if(field.value==="skip")return;
      imports.push(...field.dataset.indices!.split(",").map(Number));
      decisions["task:"+field.dataset.title!]=field.value==="done";
      if(field.dataset.lines)for(const line of field.dataset.lines.split(","))decisions["line:"+line]=field.value==="done";
    });
    const controls=form.querySelectorAll<HTMLButtonElement|HTMLSelectElement|HTMLInputElement>("button,input,select");
    controls.forEach(c=>c.disabled=true);
    try{
      await invoke("choose_checklist",{slug,destination:select.value,expected:plan.files,selectedPath:plan.selected,imports,decisions});
      dialog.close();
      await saved();
    }catch(error){
      controls.forEach(c=>c.disabled=false);
      output.textContent=String(error);
    }
  };
  document.body.append(dialog);
  dialog.showModal();
}
