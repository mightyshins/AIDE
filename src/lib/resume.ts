export interface ReadingPlace {
  tab: string;
  folder: string;
  fileTab: string;
  subdir: string;
  selected: string;
  listTop: number;
  previewTop: number;
  contentTop: number;
  mode: string;
  pageTop: number;
  panelTop: number;
  milestone: number | null;
}

export function readLocal<T>(key: string): T | null {
  try { return JSON.parse(localStorage.getItem(key) ?? "null"); } catch { return null; }
}
export function writeLocal(key: string, data: unknown): boolean {
  try {
    if (data === null) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(data));
    return true;
  } catch { return false; }
}
export function projectKey(slug: string, topic: string) {
  return "aide.workspace.v1:" + JSON.stringify([slug, topic]);
}
export function draftId(slug: string, kind: string, folder: string, subdir: string, name: string) {
  return projectKey(slug, JSON.stringify(["editing", kind, folder, subdir, name]));
}

