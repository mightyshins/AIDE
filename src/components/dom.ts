export const esc = (s: string) => s.replace(/[&<>"']/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));

export const app = document.querySelector<HTMLDivElement>("#app")!;

export function createDialog(className = "") {
  const dialog = document.createElement("dialog");
  dialog.className = className;
  dialog.addEventListener("close", () => dialog.remove(), { once: true });
  return dialog;
}
