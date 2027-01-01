import { reviewChecklist } from "../checklistSetup";
import { app, createDialog } from "../components/dom";
import { syncMail } from "../components/mail";
import { setToast } from "../components/notifications";
import { allowPreviewChange, showPreview } from "../components/preview";
import { render } from "./render";
import { demoState, todoView, ui } from "./state";
import { type ProjectInfo, type UiTab } from "./types";
import { isSharedFolder } from "../lib/files";
import { isMarkdownName } from "../lib/markdown";
import { loadingLabel } from "../lib/polish";
import { PREVIEW_LAYOUT_KEY } from "../lib/preview";
import { projectKey, readLocal, type ReadingPlace, writeLocal } from "../lib/resume";
import { pollJobsNotifications } from "../services/jobs";
import { loadShared, loadTabFiles } from "../services/listings";
import { rememberProject } from "../services/preferences";
import { newWorkspace } from "../workspace";

export function rememberPlace() {
  if (ui.restoring || ui.readingProject !== ui.current.slug || ui.loading || !ui.invokeFn) return;
  const scroll = (selector: string) => app.querySelector<HTMLElement>(selector)?.scrollTop ?? 0;
  const selected = ui.previewCtx && ui.previewCtx.kind !== "agents" ? ui.previewCtx.name : "";
  const scrollBody = app.querySelector<HTMLElement>(".previewPane .md,.modalCard .md,.previewPane pre:not(.syntaxMd),.modalCard pre:not(.syntaxMd),#editor:not([hidden])");
  const place: ReadingPlace = {
    tab: ui.tab, fileTab: ui.fileTab, subdir: ui.fileSubdir, folder: ui.sharedFolder,
    selected, listTop: scroll(".mailRows,.fileBrowser .splitList"),
    previewTop: scroll(".previewPane,.modalCard"),
    contentTop: scrollBody?.scrollTop ?? 0,
    mode: ui.previewMode,
    pageTop: document.scrollingElement?.scrollTop ?? 0, panelTop: scroll(".panel"),
    milestone: ui.viewing
  };
  writeLocal(projectKey(ui.current.slug, "place"), place);
  writeLocal(projectKey(ui.current.slug, "place/"+ui.tab), place);
  if (ui.tab === "snippets") {
    writeLocal(projectKey(ui.current.slug, "snippetQuery"), ui.snippetQuery);
    writeLocal(projectKey(ui.current.slug, "snippetScope"), ui.snippetFilter);
    writeLocal(projectKey(ui.current.slug, "snippetId"), ui.selectedSnippet);
    writeLocal(projectKey(ui.current.slug, "snippetScroll"), scroll(".snippetList"));
  }
}

function watchReadingPlace() {
  ui.readingProject = ui.current.slug;
  rememberPlace();
}

async function restoreTab(place: ReadingPlace, tab: UiTab, turn: number) {
  if (isSharedFolder(place.folder)) ui.sharedFolder = place.folder;
  if (ui.project.tabs.some(t => t.exists && t.name === place.fileTab)) {
    ui.fileTab = place.fileTab;
    if (typeof place.subdir === "string") ui.fileSubdir = place.subdir;
  }
  await displayTab(tab);
  if (turn !== ui.workspaceEpoch || (ui.tab as UiTab) !== tab) return;
  if (tab === "files" && ui.fileSubdir && ui.listNote) { ui.fileSubdir = ""; await loadTabFiles(); }
  if (turn !== ui.workspaceEpoch || (ui.tab as UiTab) !== tab) return;
  const list = tab === "files" ? ui.tabFiles : ui.sharedFiles;
  if ((tab === "files" || tab === "shared") && list.some(f => f.name === place.selected && !f.is_dir)) {
    if (tab === "files") ui.paneHidden = false;
    await showPreview(tab === "files" ? "tab" : "shared", place.selected);
    if (turn !== ui.workspaceEpoch || (ui.tab as UiTab) !== tab) return;
    if (ui.preview && place.mode === "source" && isMarkdownName(place.selected)) {
      ui.previewMode = "source"; render();
    }
  }
  if (turn !== ui.workspaceEpoch || (ui.tab as UiTab) !== tab) return;
  const restore = (selector: string, top: number) => {
    const item = app.querySelector<HTMLElement>(selector);
    if (item && Number.isFinite(top)) item.scrollTop = top;
  };
  restore(".mailRows,.fileBrowser .splitList", place.listTop);
  restore(".previewPane,.modalCard", place.previewTop);
  restore(".previewPane .md,.modalCard .md,.previewPane pre:not(.syntaxMd),.modalCard pre:not(.syntaxMd),#editor:not([hidden])", place.contentTop);
  restore(".panel", place.panelTop);
  if (Number.isFinite(place.pageTop)) window.scrollTo(0, place.pageTop);
}

export async function resumeWorkspace() {
  ui.noteVisible=!!readLocal<string>(projectKey(ui.current.slug,"leftOff"));
  const slug = ui.current.slug;
  const turn = ++ui.workspaceEpoch;
  ui.restoring = true;
  ui.readingProject = "";
  ui.fileRequest++;
  ui.sharedRequest++;
  ui.notificationRevision++;
  ui.mail = { incoming: 0, replies: {} };
  ui.viewing = null;
  ui.folderQuery=""; ui.mailFilter="All";
  ui.fileTab = ""; ui.fileSubdir = ""; ui.sharedFolder = "incoming";
  ui.preview = null; ui.previewCtx = null; ui.lastUndo = null;
  ui.jobs = []; ui.notifications = []; ui.dryRunDone = {}; ui.logView = null;
  ui.tab = "checklist";
  const place = readLocal<ReadingPlace>(projectKey(slug, "place"));
  ui.snippetQuery = readLocal<string>(projectKey(slug, "snippetQuery")) ?? "";
  ui.snippetProject = slug;
  ui.selectedSnippet = readLocal<string>(projectKey(slug, "snippetId")) ?? "";
  ui.snippetScroll = readLocal<number>(projectKey(slug, "snippetScroll")) ?? 0;
  ui.snippetFilter = "all";
  const scope=readLocal<string>(projectKey(slug,"snippetScope"));
  if(scope && ["everything","all","project","global"].includes(scope)) ui.snippetFilter=scope;
  try {
    await refresh();
    if (turn !== ui.workspaceEpoch || ui.current.slug !== slug || ui.project.slug !== slug) return;
    if (place && ["checklist","files","shared","snippets","settings","actions"].includes(place.tab)) {
      const tab = place.tab as UiTab;
      if (typeof place.milestone === "number" && (place.milestone===todoView || ui.project.milestones.some(m => m.n === place.milestone))) {
        ui.viewing = place.milestone;
        await refresh();
      }
      if (turn !== ui.workspaceEpoch) return;
      await restoreTab(place, tab, turn);
    }
    void syncMail();
  } finally {
    if (turn === ui.workspaceEpoch) { ui.restoring = false; watchReadingPlace(); }
  }
}

export async function refresh() {
  ui.loading = loadingLabel(ui.current.name); render();
  if (ui.invokeFn) {
    try {
      const slug = ui.current.slug;
      const fresh = await ui.invokeFn("get_project_state", { slug, milestone: ui.viewing });
      if (ui.current.slug !== slug) return;
      ui.project = fresh;
    } catch (e) { setToast(String(e), "error"); }
  } else ui.project = demoState(ui.current.slug, ui.demoMd, ui.viewing);
  if (!ui.project.tabs.some((t) => t.name === ui.fileTab)) ui.fileTab = ui.project.tabs[0]?.name ?? "";
  ui.loading = "";
  render();
}

export async function openTab(tab: UiTab) {
  if (!(await allowPreviewChange())) return;
  if (tab === ui.tab && !ui.restoring) return;
  rememberPlace();
  const saved = readLocal<ReadingPlace>(projectKey(ui.current.slug,"place/"+tab));
  const turn = ++ui.workspaceEpoch;
  ui.restoring = true;
  try {
    if (saved && saved.tab===tab) await restoreTab(saved,tab,turn);
    else await displayTab(tab);
  } finally {
    if(turn===ui.workspaceEpoch) { ui.restoring=false; watchReadingPlace(); }
  }
}

export async function syncMilestones() {
  if (!ui.invokeFn) return;
  const project = ui.project, slug = ui.current.slug, milestone = ui.viewing;
  try {
    const fresh = await ui.invokeFn("get_project_state", { slug, milestone });
    if (project !== ui.project || slug !== ui.current.slug || milestone !== ui.viewing) return;
    if (JSON.stringify(project.milestones) === JSON.stringify(fresh.milestones)
        && project.current_milestone === fresh.current_milestone) return;
    const picker = app.querySelector<HTMLSelectElement>("#milestone");
    if (milestone !== null && milestone !== todoView && !fresh.milestones.some((m:{n:number})=>m.n===milestone)) {
      ui.viewing = null;
      await refresh();
      return;
    }
    if (!picker || !fresh.milestones.length || project.current_milestone !== fresh.current_milestone) {
      ui.project = fresh;
      render();
      return;
    }
    project.milestones = fresh.milestones;
    // Update only the options so an open editor retains focus and its draft.
    picker.options.length = 2;
    for (const m of project.milestones)
      picker.add(new Option(m.label + (m.current ? " · current" : ""), String(m.n)));
    picker.value = milestone === null ? "" : String(milestone);
  } catch { /* Retry on the next poll or tab change. */ }
}

export async function displayTab(tab: UiTab) {
  void syncMilestones();
  ui.folderQuery=""; ui.mailFilter="All";
  if (ui.tab === "files") { ui.fileRequest++; ui.loading = ""; }
  if (ui.tab === "shared") { ui.sharedRequest++; ui.loading = ""; }
  ui.tab = tab; ui.preview = null; ui.previewCtx = null;
  if (tab === "shared") {
    try { ui.sharedLayout = localStorage.getItem(PREVIEW_LAYOUT_KEY + ".shared") === "modal" ? "modal" : "split"; }
    catch { ui.sharedLayout = "split"; }
  }
  if (tab === "files") return loadTabFiles();
  if (tab === "shared") return loadShared();
  render();
}

export function bindNavigation() {
  document.querySelector<HTMLSelectElement>("#picker")!.onchange = async (e) => {
    const picker = e.target as HTMLSelectElement;
    if (!(await allowPreviewChange())) { picker.value = ui.current.slug; return; }
    rememberPlace();
    if (picker.value === "+new" || picker.value === "+existing") {
      const importing = picker.value === "+existing";
      picker.value = ui.current.slug;
      newWorkspace(async slug => {
        try {
          ui.projects = await ui.invokeFn!("list_projects") as ProjectInfo[];
          const project = ui.projects.find(p => p.slug === slug);
          if (!project) throw new Error("Project saved. Reopen AIDE to refresh the project list.");
          ui.sharedFolder = "incoming"; ui.sharedFiles = []; ui.lastUndo = null;
          rememberPlace();
          ui.current = project;
          rememberProject();
          ui.viewing = null; ui.fileTab = ""; ui.fileSubdir = ""; ui.dryRunDone = {}; ui.logView = null; ui.jobs = [];
          await resumeWorkspace();
          await pollJobsNotifications();
          if(importing && slug===ui.current.slug)await chooseTasks();
        } catch (err) { setToast(String(err), "error"); render(); }
      }, importing);
      return;
    }
    ui.sharedFolder = "incoming";
    ui.sharedFiles = [];
    ui.lastUndo = null;
    ui.current = ui.projects.find((p) => p.slug === (e.target as HTMLSelectElement).value) ?? ui.current;
    rememberProject();
    ui.viewing = null; ui.preview = null; ui.previewCtx = null; ui.fileSubdir = ""; ui.dryRunDone = {}; ui.logView = null; ui.jobs = [];
    void resumeWorkspace().then(pollJobsNotifications);
  };
  const addMilestones = app.querySelector<HTMLButtonElement>("#addMilestones");
  if (addMilestones) addMilestones.onclick = async () => {
    if (!(await allowPreviewChange())) return;
    const milestones = ui.project.milestones;
    const expected = milestones.length ? milestones[milestones.length - 1].n + 1 : (ui.project.current_milestone ?? 1);
    const dialog = createDialog("handoff milestoneForm");
    dialog.setAttribute("aria-labelledby", "newMilestoneTitle");
    dialog.innerHTML = `<form><h2 id="newMilestoneTitle">Add milestone M${expected}</h2><label>Title<input required autofocus placeholder="First working version" /></label>
      <p>Creates M${expected}.md. ${milestones.length ? "The current milestone setting stays the same." : "The first milestone becomes current."}</p><output role="alert"></output>
      <div class="handoffFoot"><button type="button">Cancel</button><button type="submit" class="mini on">Create milestone</button></div></form>`;
    const slug = ui.current.slug;
    document.body.append(dialog);
    dialog.querySelector("button")!.onclick = () => dialog.close();
    dialog.querySelector("form")!.onsubmit = async event => {
      event.preventDefault();
      const submit = dialog.querySelector<HTMLButtonElement>("[type=submit]")!;
      if (submit.disabled) return;
      submit.disabled = true;
      dialog.oncancel = e => e.preventDefault();
      dialog.querySelector("button")!.disabled = true;
      try {
        if (!ui.invokeFn) throw new Error("Open the desktop app to create a milestone.");
        const title = dialog.querySelector("input")!.value.trim();
        if (!title) throw new Error("Enter a milestone title.");
        const result = await ui.invokeFn("add_milestone", { slug, title, expected });
        dialog.close();
        if (ui.current.slug !== slug) return;
        rememberPlace();
        ui.project = result;
        ui.viewing = expected;
        if (!result.milestone_tab) {
          await displayTab("checklist");
          return;
        }
        ui.fileTab = result.milestone_tab;
        ui.fileSubdir = "";
        ui.paneHidden = false;
        const turn = ++ui.workspaceEpoch;
        await displayTab("files");
        if (ui.current.slug !== slug || turn !== ui.workspaceEpoch || ui.fileTab !== result.milestone_tab || ui.fileSubdir) return;
        await showPreview("tab", "M" + expected + ".md");
      } catch (e) {
        dialog.querySelector("output")!.textContent = String(e);
        submit.disabled = false;
        dialog.oncancel = null;
        dialog.querySelector("button")!.disabled = false;
        if (ui.current.slug === slug) void syncMilestones();
      }
    };
    dialog.showModal();
  };
  const milestonePicker = document.querySelector<HTMLSelectElement>("#milestone");
  if (milestonePicker) milestonePicker.onchange = async (e) => {
    if (!(await allowPreviewChange())) { milestonePicker.value = ui.viewing === null ? "" : String(ui.viewing); return; }
    const v = (e.target as HTMLSelectElement).value;
    ui.viewing = v === "" ? null : parseInt(v, 10); refresh();
  };
  app.querySelectorAll<HTMLButtonElement>("[data-uitab]").forEach((b) =>
    b.onclick = () => openTab(b.dataset.uitab as UiTab));
}

export async function chooseTasks() {
  if(!ui.invokeFn || !(await allowPreviewChange()))return;
  const slug=ui.current.slug;
  try {
    await reviewChecklist(slug,ui.invokeFn,async()=>{
      if(slug!==ui.current.slug)return;
      ui.viewing=ui.project.milestones.length?todoView:null;
      await refresh();
      setToast("Checklist saved · "+ui.project.source_label,"success");
      render();
    });
  } catch(error){setToast(String(error),"error");render();}
}
