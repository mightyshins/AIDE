import { openCapture } from "../components/capture";
import { closePreview } from "../components/preview";
import { openTab, refresh } from "./navigation";
import { render } from "./render";
import { ui } from "./state";
import { finishTask } from "../features/checklist";
import { applyDone, applySkip } from "../lib/checklist";
import { shortcutFor } from "../lib/polish";
import { shouldClosePreview } from "../lib/preview";

export function installShortcuts() {
  document.addEventListener("keydown", (e) => {
    if (document.querySelector("dialog[open]")) return;
    if (shouldClosePreview(e.key, !!ui.preview)) { e.preventDefault(); closePreview(); return; }
    if (e.key === "Escape") {
      if (ui.ctxMenu) { ui.ctxMenu = null; render(); }
      else if (ui.bellOpen) { ui.bellOpen = false; render(); }
      return;
    }
    const ae = document.activeElement as HTMLElement | null;
    const typing = !!ae && (ae.tagName === "INPUT" || ae.tagName === "TEXTAREA" ||
      ae.tagName === "SELECT" || ae.isContentEditable);
    if (ae?.isContentEditable) return;
    if (ae?.id === "editor" && (e.ctrlKey || e.metaKey)) return; // leave editor combos alone
    const a = shortcutFor({ key: e.key, ctrlKey: e.ctrlKey, metaKey: e.metaKey, altKey: e.altKey, typing });
    if (!a) return;
    e.preventDefault();
    switch (a.type) {
      case "tab": openTab(a.tab); break;
      case "settings": openTab("settings"); break;
      case "focus-capture": openCapture(); break;
      case "refresh": refresh(); break;
      case "done": if (ui.project.next && !ui.project.readonly_browse)
        finishTask(false, { slug: ui.current.slug, milestone: ui.viewing }, () => applyDone(ui.demoMd)); break;
      case "skip": if (ui.project.next && !ui.project.readonly_browse)
        finishTask(true, { slug: ui.current.slug, milestone: ui.viewing }, () => applySkip(ui.demoMd)); break;
    }
  });
}
