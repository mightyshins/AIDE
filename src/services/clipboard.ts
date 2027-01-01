import { setToast } from "../components/notifications";
import { render } from "../core/render";
import { demoText, ui } from "../core/state";

export async function writeClipboard(text: string) {
  try { await navigator.clipboard.writeText(text); }
  catch {
    const ta = document.createElement("textarea");
    ta.value = text; document.body.appendChild(ta); ta.select();
    try {
      if (!document.execCommand("copy")) throw new Error("Copy failed.");
    } finally { ta.remove(); }
  }
}

export async function copyText(text: string) {
  try { await writeClipboard(text); }
  catch {
    setToast("Copy failed.", "error"); render(); return;
  }
  setToast("Copied.", "success"); render();
}

export async function copyContents(kind: "tab" | "shared", name: string) {
  try {
    const text = ui.invokeFn
      ? await ui.invokeFn("file_contents", { slug: ui.current.slug, kind,
          location: kind === "tab" ? ui.fileTab : ui.sharedFolder, name, subdir: kind === "tab" ? ui.fileSubdir : "" })
      : (demoText[name] ?? (() => { throw `${name} is not text.`; })());
    await copyText(text);
  } catch (e) { setToast(String(e), "error"); render(); }
}

export async function copyPath(kind: "tab" | "shared", name: string) {
  try {
    const path = ui.invokeFn
      ? await ui.invokeFn("file_path", { slug: ui.current.slug, kind,
          location: kind === "tab" ? ui.fileTab : ui.sharedFolder, name, subdir: kind === "tab" ? ui.fileSubdir : "" })
      : `demo://${kind === "tab" ? ui.fileTab : ui.sharedFolder}/${name}`;
    await copyText(path);
  } catch (e) { setToast(String(e), "error"); render(); }
}
