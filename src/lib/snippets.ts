export interface Snippet {
  id: string; title: string; body: string; tags: string[]; project: string;
}

export function searchSnippets(list: Snippet[], query: string): Snippet[] {
  const q = query.trim().toLowerCase();
  if (!q) return list;
  return list.filter((s) =>
    [s.title, s.body, s.project, ...s.tags].join(" ").toLowerCase().includes(q));
}

export function parseTags(raw: string): string[] {
  return [...new Set(raw.split(/[,\s]+/).map((t) => t.trim().toLowerCase()).filter(Boolean))];
}

export function removeSnippet(list: Snippet[], id: string): Snippet[] {
  return list.filter((s) => s.id !== id);
}

export function updateSnippet(list: Snippet[], id: string,
  patch: { title: string; body: string; tags: string[] }): Snippet[] | null {
  if (!list.some((s) => s.id === id)) return null;
  return list.map((s) => s.id === id
    ? { ...s, title: patch.title.trim(), body: patch.body, tags: patch.tags } : s);
}
