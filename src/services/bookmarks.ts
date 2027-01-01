import { preference } from "./preferences";
import { ui } from "../core/state";
import { type DocumentRef } from "../core/types";
import { projectKey, readLocal, writeLocal } from "../lib/resume";

export function documentRef(kind:DocumentRef["kind"], name:string):DocumentRef {
  return {slug:ui.current.slug,kind,folder:kind==="tab"?ui.fileTab:ui.sharedFolder,subdir:kind==="tab"?ui.fileSubdir:"",name};
}

export function bookmarks(group:string) {
  return readLocal<DocumentRef[]>(projectKey(ui.current.slug,group)) ?? [];
}

// Keep the full list for writes, including hidden pins and recent entries.
export function visibleFileName(name:string, showBackups:boolean) {
  return showBackups || !name.toLowerCase().endsWith(".bak");
}

export function visibleBookmarks(group:string) {
  const show = preference("showBackups");
  return bookmarks(group).filter(doc => visibleFileName(doc.name, show));
}

export function sameDocument(a:DocumentRef,b:DocumentRef) {
  return a.slug===b.slug && a.folder===b.folder && a.subdir===b.subdir && a.name===b.name && a.kind===b.kind;
}

export function recordDocument(doc:DocumentRef,group:string) {
  const entries=bookmarks(group);
  const rest=entries.filter(d=>!sameDocument(d,doc));
  if(group==="Recent" || entries.length===rest.length) rest.unshift(doc);
  writeLocal(projectKey(doc.slug,group),group==="Recent"?rest.slice(0,10):rest);
}
