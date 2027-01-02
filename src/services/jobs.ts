import { actionsPanel, bindJobRows, busyJob, jobKey, jobSummary, openLog, startingJobs } from "../components/actionRows";
import { app, esc } from "../components/dom";
import { syncMail } from "../components/mail";
import { setToast, bindNotifications, notificationPanel } from "../components/notifications";
import { render } from "../core/render";
import { ui } from "../core/state";
import { type JobInfo, type NotificationInfo } from "../core/types";
import { finishedToast, nowText, runningJobs, unreadCount } from "../lib/actions";
import { preference } from "./preferences";

function localStamp(): string {
  const d = new Date(), pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}`;
}

function updateBackgroundStatus() {
  const now = app.querySelector(".headerNow");
  if (now) now.innerHTML = `<span class="label">NOW</span> ${esc(nowText(ui.jobs))}`;
  const bell = app.querySelector("#bellBtn");
  const unread = unreadCount(ui.notifications);
  if (bell) bell.innerHTML = `Notifications${unread ? ` <span class="badge bellBadge">${unread}</span>` : ""}`;
  const notes = app.querySelector(".bellPanel");
  if (notes && ui.bellOpen) {
    notes.outerHTML = notificationPanel();
    bindNotifications();
  }
  const actionTab = app.querySelector("[data-uitab=actions]");
  const running = runningJobs(ui.jobs).length;
  if (actionTab) actionTab.innerHTML = `Actions${running ? ` <span class="badge">${running} running</span>` : ""}`;
  const panel = app.querySelector(".jobColumn");
  if (ui.tab === "actions" && panel) {
    const template = document.createElement("template");
    template.innerHTML = actionsPanel();
    const next = template.content.querySelector(".jobColumn")!;
    const rows = panel.querySelector(":scope > .rows,:scope > .muted");
    const updated = next.querySelector(":scope > .rows,:scope > .muted");
    if (rows && updated && rows.outerHTML !== updated.outerHTML) {
      const scroll = rows.scrollTop;
      const focused = document.activeElement as HTMLElement | null;
      const oldButtons = new Map(Array.from(rows.querySelectorAll<HTMLButtonElement>("[data-job-log]"), b => [b.dataset.jobLog, b] as const));
      updated.querySelectorAll<HTMLButtonElement>("[data-job-log]").forEach(b => {
        const existing = oldButtons.get(b.dataset.jobLog);
        if (existing) b.replaceWith(existing);
        else b.onclick = () => { const j = ui.jobs.find(job => job.id === b.dataset.jobLog); if (j) void openLog(j); };
      });
      rows.replaceWith(updated);
      updated.scrollTop = scroll;
      if (focused && updated.contains(focused)) focused.focus({ preventScroll: true });
    }
    app.querySelectorAll<HTMLButtonElement>("[data-run-action]").forEach(b=>{
      const info=b.parentElement?.querySelector(".inlineJob");
      const updated=jobSummary(b.dataset.runAction!);
      if(info && info.outerHTML!==updated) {
        const focused=info.contains(document.activeElement);
        const row=info.parentElement;
        info.outerHTML=updated;
        if(focused) row?.querySelector<HTMLButtonElement>("[data-failure],[data-pin-action]")?.focus({preventScroll:true});
      }
    });
    bindJobRows();
  }
  if (ui.toast && !app.querySelector(".toast:not(.undoBanner)")) {
    const note = document.createElement("p");
    note.className = "toast toast-" + ui.toast.kind;
    note.setAttribute("role", "status");
    note.textContent = ui.toast.text;
    const dismiss = document.createElement("button");
    dismiss.className = "mini"; dismiss.textContent = "×"; dismiss.setAttribute("aria-label", "Dismiss");
    dismiss.onclick = () => { setToast(""); note.remove(); };
    note.append(" ", dismiss);
    app.querySelector(".pinned")?.append(note);
  }
}

export async function pollJobsNotifications() {
  if (!ui.invokeFn) return;
  try {
    const revision = ui.notificationRevision;
    const slug = ui.current.slug;
    const [nextJobs, nextNotes] = await Promise.all([
      ui.invokeFn("list_jobs", { slug: ui.current.slug }) as Promise<JobInfo[]>,
      ui.invokeFn("notifications_poll", { slug: ui.current.slug }) as Promise<NotificationInfo[]>,
    ]);
    if (revision !== ui.notificationRevision || slug !== ui.current.slug) return;
    const doneToast = finishedToast(ui.jobs, nextJobs);
    for (const deploy of ui.project.deploys) {
      const dryLabel=deploy.name+" (dry-run)";
      const last=nextJobs.find(j=>j.label===dryLabel || j.label===deploy.name);
      ui.dryRunDone[deploy.name]=last?.label===dryLabel && last.status==="done" && !startingJobs.has(jobKey(deploy.name));
    }
    const changed = JSON.stringify([nextJobs, nextNotes]) !== JSON.stringify([ui.jobs, ui.notifications]);
    ui.jobs = nextJobs; ui.notifications = nextNotes;
    if (doneToast && !ui.toast && !preference("quiet")) setToast(doneToast, "success");
    if (changed) updateBackgroundStatus();
    if (changed || ui.tab === "shared") void syncMail();
  } catch { /* poll is best-effort; next tick retries */ }
}

function demoJob(label: string, onDone?: () => void) {
  const job: JobInfo = { id: `demo${Date.now()}`, slug: ui.current.slug, label,
    status: "running", log_name: `run-demo-${localStamp()}.log`,
    started_label: localStamp(), detail: "" };
  ui.jobs = [job, ...ui.jobs]; render();
  setTimeout(() => {
    job.status = "done"; job.detail = "demo";
    ui.notifications = [{ id: `n${Date.now()}`, kind: "job", title: `${label}: done`,
      body: "demo", read: false, created_label: localStamp() }, ...ui.notifications];
    if (!preference("quiet")) setToast(`${label}: done. Log ${job.log_name}`, "success");
    onDone?.(); render();
  }, 800);
}

export async function startJob(cmd: string, name: string, demoDone?: () => void, dryRunId?: string) {
  if(busyJob(name))return;
  const slug=ui.current.slug;
  const key=jobKey(name);
  startingJobs.add(key);
  bindJobRows();
  try {
    if (ui.invokeFn) {
      const job = await ui.invokeFn(cmd, { slug, name, stamp: localStamp(), dryRunId }) as JobInfo;
      if(slug!==ui.current.slug)return;
      ui.jobs = [job, ...ui.jobs.filter((j) => j.id !== job.id)];
      setToast(`${name} running. Log ${job.log_name}`, "success");
      render();
      setTimeout(pollJobsNotifications, 1500);
    } else demoJob(cmd === "deploy_dry_run" ? `${name} (dry-run)` : name, demoDone);
  } catch (e) { if(ui.current.slug===slug){setToast(String(e), "error"); render();} }
  finally { startingJobs.delete(key); if(ui.current.slug===slug) bindJobRows(); }
}

export async function runHousekeeping(name: string, undo: boolean, expected: string[] = []) {
  let committed = false;
  try {
    if (ui.invokeFn) {
      const r = await ui.invokeFn(undo ? "undo_housekeeping" : "run_housekeeping",
        { slug: ui.current.slug, name, expected });
      ui.hkUndo[name] = !undo && r.can_undo;
      committed = true;
      setToast(`${name}: ${r.moved.length} ${undo ? "restored" : "moved"}${r.skipped.length ? `, skipped ${r.skipped.join(", ")}` : ""}.`, "success");
      ui.notifications = await ui.invokeFn("notifications_list");
    } else { ui.hkUndo[name] = !undo; setToast(`${name}: 0 ${undo ? "restored" : "moved"} (demo).`, "success"); }
  } catch (e) {
    if (String(e).startsWith("Check move state.")) ui.hkUndo[name] = false;
    setToast((committed ? "Housekeeping completed. Notification refresh failed: " : "") + String(e), "error");
  }
  render();
}
