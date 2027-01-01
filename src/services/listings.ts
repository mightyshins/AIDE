import { syncMail } from "../components/mail";
import { render } from "../core/render";
import { demoShared, demoTabFiles, ui } from "../core/state";
import type { FileEntry } from "../core/types";
import { isImageName } from "../lib/files";
import { loadingLabel } from "../lib/polish";

export async function loadTabFiles() {
  const request = ++ui.fileRequest;
  const { invokeFn, fileTab: tab, fileSubdir: subdir } = ui;
  const slug = ui.current.slug;
  const current = () => request === ui.fileRequest && slug === ui.current.slug
    && tab === ui.fileTab && subdir === ui.fileSubdir;
  ui.fileModal = false;
  ui.preview = null; ui.previewCtx = null; ui.listNote = "";
  ui.tabFiles = [];
  ui.thumbs = {};
  ui.loading = tab ? loadingLabel(tab) : "";
  render();
  if (!tab) return;
  try {
    const entries: FileEntry[] = invokeFn
      ? await invokeFn("list_tab_files", { slug, tab, subdir })
      : demoTabFiles[tab] ?? [];
    if (!current()) return;
    ui.tabFiles = entries;
    if (invokeFn) {
      const images = entries.filter(f => !f.is_dir && isImageName(f.name)).slice(0, 24);
      await Promise.all(images.map(async ({ name }) => {
        try {
          const preview = await invokeFn("preview_tab_file", { slug, tab, name, subdir });
          if (current() && preview.image) ui.thumbs[name] = preview.image;
        } catch { /* Thumbnails are optional. */ }
      }));
    }
  } catch (e) {
    if (current()) ui.listNote = String(e);
  }
  if (!current()) return;
  ui.loading = "";
  render();
}

export async function loadShared() {
  const request = ++ui.sharedRequest;
  const folder = ui.sharedFolder;
  const slug = ui.current.slug;
  ui.preview = null; ui.previewCtx = null; ui.listNote = "";
  ui.sharedFiles = [];
  ui.loading = loadingLabel(folder); render();
  try {
    const entries = ui.invokeFn ? await ui.invokeFn("list_shared", { slug, folder }) : demoShared[folder];
    if (request !== ui.sharedRequest || slug !== ui.current.slug || ui.tab !== "shared") return;
    ui.sharedFiles = entries;
    await syncMail();
  } catch (e) { if (request === ui.sharedRequest) ui.listNote = String(e); }
  if (request === ui.sharedRequest) { ui.loading = ""; render(); }
}
