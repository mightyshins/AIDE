// Preview layout: modal overlay (default) or horizontal split
// (list left, preview right). Choice is remembered in localStorage.
export type PreviewLayout = "modal" | "split";
export const PREVIEW_LAYOUT_KEY = "aide.previewLayout";

export function parsePreviewLayout(v: string | null | undefined): PreviewLayout {
  return v === "split" ? "split" : "modal";
}
export function togglePreviewLayout(l: PreviewLayout): PreviewLayout {
  return l === "modal" ? "split" : "modal";
}
/** Esc closes an open preview; other keys / closed preview: no-op. */
export function shouldClosePreview(key: string, open: boolean): boolean {
  return open && key === "Escape";
}
/** Unsaved editor text differing from the loaded preview needs a confirm. */
export function hasUnsavedEdits(mode: string, editorText: string | null, loadedText: string): boolean {
  return mode === "edit" && editorText !== null && editorText !== loadedText;
}
