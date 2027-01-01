import "./style.css";
import { setToast } from "./components/notifications";
import { installEvents } from "./core/events";
import { resumeWorkspace, syncMilestones } from "./core/navigation";
import { render } from "./core/render";
import { renderWorkspace, tick } from "./core/shell";
import { ui } from "./core/state";
import { type ProjectInfo } from "./core/types";
import { suggestIgnoreRules } from "./features/settings";
import { receiveTabDrop } from "./features/files";
import { outgoingWorkspace } from "./features/shared";
import { installDrops } from "./handoff";
import { setSnippetSource } from "./lib/markdownEditor";
import { type Snippet } from "./lib/snippets";
import { pollJobsNotifications } from "./services/jobs";
import { LAST_PROJECT_KEY, applySettings } from "./services/preferences";

async function init() {
  try {
    const { invoke } = await import("@tauri-apps/api/core");
    ui.invokeFn = invoke as any;
    const list = await ui.invokeFn!("list_projects") as ProjectInfo[];
    if (list.length) {
      ui.projects = list;
      let previous: string | null = null;
      try { previous = localStorage.getItem(LAST_PROJECT_KEY); } catch { /* Storage unavailable */ }
      ui.current = list.find(p => p.ok && p.slug === previous) ?? list.find(p => p.ok) ?? list[0];
    }
    ui.snippets = await ui.invokeFn!("snippets_list") as Snippet[];
    await resumeWorkspace();
    await pollJobsNotifications();
    void installDrops(() => ui.tab === "shared" ? outgoingWorkspace() : null, receiveTabDrop).catch(e => {
      setToast(String(e), "error"); render();
    });
    await suggestIgnoreRules(list);
  } catch { render(); }
}

setSnippetSource(() => ui.snippets.filter(s => !s.project || s.project === ui.current.slug));
installEvents(renderWorkspace);
applySettings();
render();
setInterval(tick, 1000);
setInterval(pollJobsNotifications, 15000);
setInterval(syncMilestones, 15000);
void init();
