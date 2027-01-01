import { app, esc } from "./dom";
import { incomingFolder, ui } from "../core/state";
import { type MailSummary, type ReplyLink } from "../core/types";
import { savedBrief } from "../handoff";
import { type SharedFolder } from "../lib/files";

export function linksFor(name: string): ReplyLink[] {
  return Object.hasOwn(ui.mail.replies, name) ? ui.mail.replies[name] : [];
}

export function folderBadge(folder: SharedFolder) {
  return folder === "incoming" && ui.mail.incoming ? `<span class="badge">${ui.mail.incoming}</span>` : "";
}

export async function syncMail() {
  if (!ui.invokeFn || !ui.current.ok) return;
  const slug = ui.current.slug;
  const version = ++ui.mailVersion;
  try {
    const summary = await ui.invokeFn("mail_summary", { slug }) as MailSummary;
    if (ui.current.slug !== slug || version !== ui.mailVersion) return;
    ui.mail = summary;
    const tab = app.querySelector("[data-uitab=shared]");
    const folder = app.querySelector("[data-shared=incoming]");
    for (const node of [tab, folder]) {
      if (!node) continue;
      if (node.querySelector(".badge")?.textContent === (ui.mail.incoming ? String(ui.mail.incoming) : "")) continue;
      node.querySelector(".badge")?.remove();
      if (ui.mail.incoming) node.insertAdjacentHTML("beforeend", folderBadge("incoming"));
    }
    if (ui.tab === "shared" && incomingFolder()) {
      app.querySelectorAll<HTMLElement>("[data-mail-state]").forEach(el =>
        { const label = mailLabel(el.dataset.mailState!); if (el.textContent !== label) el.textContent = label; });
    }
  } catch { /* A missing mailbox stays usable via its existing error UI. */ }
}

export function mailLabel(name: string) {
  const labels: string[] = [];
  if (savedBrief(ui.current.slug, name)) labels.push("Draft");
  if (linksFor(name).length) labels.push("Replied");
  return labels.join(" · ");
}

export function replyControls() {
  if (!ui.previewCtx || ui.previewCtx.kind !== "shared" || !incomingFolder() || ui.previewCtx.location !== ui.sharedFolder) return "";
  const links = linksFor(ui.previewCtx.name);
  return `<button class="mini on" id="replyBrief">${savedBrief(ui.current.slug, ui.previewCtx.name) ? "Resume draft" : "Reply"}</button>
    ${links.length ? `<div class="replyLinks"><span>Replied</span>${links.map(([folder, file]) =>
      `<button class="mini" data-reply-folder="${esc(folder)}" data-reply-file="${esc(file)}">Open reply · ${esc(file)}</button>`).join("")}</div>` : ""}`;
}
