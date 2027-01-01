import { app, esc } from "./dom";
import { render } from "../core/render";
import { ui } from "../core/state";
import { emptyState, toastAutoDismissMs, type ToastKind } from "../lib/polish";
import { projectKey, writeLocal } from "../lib/resume";
import { preference } from "../services/preferences";

export function setToast(text: string, kind: ToastKind = "info") {
  ui.toast = text && text !== ui.lastUndo?.label ? { text, kind } : null;
  if (ui.toastTimer) { clearTimeout(ui.toastTimer); ui.toastTimer = null; }
  const ms = ui.toast ? toastAutoDismissMs(kind) : null;
  if (ms !== null) ui.toastTimer = setTimeout(() => {
    ui.toast = null; app.querySelector(".toast:not(.undoBanner)")?.remove();
  }, ms);
}

export function notificationPanel() {
  return ui.bellOpen ? `<section class="bellPanel" aria-label="Notifications">
    <div class="chips"><strong>Notifications</strong>
      <button class="mini" id="markReadBtn">Mark all read</button>
      <label><input type="checkbox" id="quietMode" ${preference("quiet")?"checked":""}> Quiet job alerts</label>
      <button class="mini" id="clearNotesBtn" ${ui.notifications.length ? "" : "disabled"}>Clear</button>
      <button class="mini" id="closeBellBtn">Close \u2715</button></div>
    <ul class="rows">${ui.notifications.map((n) => `<li tabindex="0" class="${n.read ? "doneItem" : ""}">
      <div>${esc(n.title)} <span class="muted">${esc(n.body)} · ${esc(n.created_label)}</span></div>
      <button class="dismissNote" data-dismiss-note="${esc(n.id)}" aria-label="Dismiss ${esc(n.title)}" title="Dismiss">×</button></li>`).join("")
      || `<li class="emptyState">${esc(emptyState("notifications"))}</li>`}</ul>
  </section>` : "";
}

export function bindNotifications() {
  const quiet=app.querySelector<HTMLInputElement>("#quietMode");
  if(quiet) quiet.onchange=()=>{writeLocal(projectKey(ui.current.slug,"quiet"),quiet.checked);};
  const undoClose = app.querySelector<HTMLButtonElement>("#undoClose");
  if (undoClose) undoClose.onclick = () => { ui.lastUndo = null; undoClose.closest(".undoBanner")?.remove(); };
  const toastClose = document.querySelector<HTMLButtonElement>("#toastClose");
  if (toastClose) toastClose.onclick = () => { setToast(""); toastClose.closest(".toast")?.remove(); };
  const bellBtn = document.querySelector<HTMLButtonElement>("#bellBtn");
  if (bellBtn) bellBtn.onclick = () => { ui.bellOpen = !ui.bellOpen; render(); };
  const closeBell = document.querySelector<HTMLButtonElement>("#closeBellBtn");
  if (closeBell) closeBell.onclick = () => { ui.bellOpen = false; render(); };
  app.querySelectorAll<HTMLButtonElement>("[data-dismiss-note]").forEach(button => {
    button.onclick = async () => {
      const id = button.dataset.dismissNote!;
      button.disabled = true;
      try {
        if (ui.invokeFn) await ui.invokeFn("notifications_dismiss", { id });
        ui.notificationRevision++;
        ui.notifications = ui.notifications.filter(n => n.id !== id);
      } catch (e) { setToast(String(e), "error"); }
      render();
    };
  });
  const clearNotes = app.querySelector<HTMLButtonElement>("#clearNotesBtn");
  if (clearNotes) clearNotes.onclick = async () => {
    clearNotes.disabled = true;
    try {
      if (ui.invokeFn) await ui.invokeFn("notifications_clear");
      ui.notificationRevision++;
      ui.notifications = [];
    } catch (e) { setToast(String(e), "error"); }
    render();
  };
  const markRead = document.querySelector<HTMLButtonElement>("#markReadBtn");
  if (markRead) markRead.onclick = async () => {
    try { ui.notifications = ui.invokeFn ? await ui.invokeFn("notifications_mark_read")
      : ui.notifications.map((n) => ({ ...n, read: true })); }
    catch (e) { setToast(String(e), "error"); }
    render();
  };
}
