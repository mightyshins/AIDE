import { render } from "../core/render";
import { ui } from "../core/state";
import { SETTINGS_KEY } from "../lib/polish";
import { projectKey, readLocal, writeLocal } from "../lib/resume";

export const LAST_PROJECT_KEY = "aide.lastProject";

export function rememberProject() {
  if (!ui.current.ok) return;
  try { localStorage.setItem(LAST_PROJECT_KEY, ui.current.slug); } catch { /* Storage unavailable */ }
}

export function savedIds(group:string):string[] {
  return readLocal<string[]>(projectKey(ui.current.slug,group)) ?? [];
}

export function toggleId(group:string,id:string) {
  const saved=savedIds(group);
  writeLocal(projectKey(ui.current.slug,group),saved.includes(id)?saved.filter(x=>x!==id):[id,...saved]);
}

export function applySettings() {
  document.documentElement.dataset.theme = ui.settings.theme;
  document.documentElement.dataset.density = ui.settings.density;
}

export function saveSettings() {
  try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(ui.settings)); } catch { /* private mode */ }
  applySettings(); render();
}

export function preference(name:string) { return readLocal<boolean>(projectKey(ui.current.slug,name)) === true; }
