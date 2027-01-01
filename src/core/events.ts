import { rememberPlace } from "./navigation";
import { connectRenderer, render } from "./render";
import { installShortcuts } from "./shortcuts";
import { ui } from "./state";

export function installEvents(draw: () => void) {
  connectRenderer(draw);
  installShortcuts();
  window.addEventListener("pagehide", rememberPlace);
  document.addEventListener("visibilitychange", () => { if (document.hidden) rememberPlace(); });
  let scrollTimer = 0;
  window.addEventListener("scroll", () => {
    if (ui.restoring) return;
    clearTimeout(scrollTimer);
    scrollTimer = window.setTimeout(rememberPlace, 240);
  }, true);
  document.addEventListener("click", (e) => {
    if (ui.ctxMenu && !(e.target as HTMLElement).closest(".ctxMenu")) { ui.ctxMenu = null; render(); }
  });
}
