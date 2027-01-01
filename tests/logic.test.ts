import { test } from "node:test";
import assert from "node:assert";
import { parseChecklist, nextItem, progress } from "../src/lib/checklist.ts";
import { validateConfig, isInsideWhitelist } from "../src/lib/validate.ts";

test("checklist parse/next/progress incl FRANK - [] style", () => {
  const items = parseChecklist("- [x] a\n- [] b\n- [ ] c\ntext\n");
  assert.equal(items.length, 3);
  assert.equal(nextItem(items)?.text, "b");
  assert.deepEqual(progress(items), { done: 1, total: 3 });
});
test("validator: good colony shape", () => {
  const r = validateConfig({ schema_version: 1, project: { name: "Colony Drift", slug: "colony-drift", root: "C:\\srv\\workspace\\Colony Drift" },
    tabs: [{ name: "LoreCodex", path: "LoreCodex", kind: "markdown" }],
    actions: [{ name: "Git status", command: ["git", "status"] }] });
  assert.equal(r.ok, true, r.errors.join(";"));
});
test("validator: escape, dup, deploy flags, shell string", () => {
  const r = validateConfig({ schema_version: 1, project: { name: "X", slug: "x", root: "C:\\x" },
    tabs: [{ name: "A", path: "..\\secret", kind: "files" }, { name: "A", path: "a", kind: "bogus" }],
    actions: [{ name: "Bad", command: "git status" }],
    deploy: [{ name: "D", newer_only: false, confirm: true, dry_run_first: true }] });
  assert.equal(r.ok, false);
  assert.ok(r.errors.length >= 5, r.errors.join(";"));
});
test("whitelist dotdot + prefix trick", () => {
  assert.equal(isInsideWhitelist("C:\\srv\\project\\a", ["C:\\srv\\project"]), true);
  assert.equal(isInsideWhitelist("C:\\srv\\project\\..\\secret", ["C:\\srv\\project"]), false);
  assert.equal(isInsideWhitelist("C:\\srv\\project-evil\\x", ["C:\\srv\\project"]), false);
});
import { applyDone, applySkip, applyCapture, milestoneNumber } from "../src/lib/checklist.ts";
import { searchSnippets, parseTags, removeSnippet, updateSnippet } from "../src/lib/snippets.ts";

test("applyDone marks first open incl - [] style, null when clear", () => {
  assert.equal(applyDone("- [x] a\n- [] b\n- [ ] c\n"), "- [x] a\n- [x] b\n- [ ] c\n");
  assert.equal(applyDone("- [x] a\n"), null);
});
test("applySkip rotates through open tasks, null when only one", () => {
  assert.equal(applySkip("- [ ] a\n- [x] x\n- [ ] b\n- [ ] c\n"), "- [x] x\n- [ ] b\n- [ ] c\n- [ ] a\n");
  assert.equal(applySkip("- [ ] a\n- [x] x\n"), null);
});
test("applyCapture creates/appends section, flattens whitespace", () => {
  assert.equal(applyCapture("# T\n- [ ] a\n", "new  thing"), "# T\n- [ ] a\n\n## Capture\n- [ ] new thing\n");
  assert.equal(applyCapture("## Capture\n- [ ] a\n\n## Later\n- [ ] z\n", "b"),
    "## Capture\n- [ ] a\n- [ ] b\n\n## Later\n- [ ] z\n");
  assert.equal(applyCapture("", "b"), "## Capture\n- [ ] b\n");
});
test("milestoneNumber standard folder", () => {
  assert.equal(milestoneNumber("M6.md"), 6);
  assert.equal(milestoneNumber("m19.md"), 19);
  assert.equal(milestoneNumber("README.md"), null);
});
test("snippets search + tags", () => {
  const list = [{ id: "1", title: "Cargo PATH", body: "rustup", tags: ["rust"], project: "aide" },
    { id: "2", title: "Audit", body: "audit.py", tags: ["frank"], project: "frank" }];
  assert.equal(searchSnippets(list, "RUST").length, 1);
  assert.equal(searchSnippets(list, "").length, 2);
  assert.deepEqual(parseTags("Rust, tauri rust"), ["rust", "tauri"]);
});
test("snippets edit + delete remove from state", () => {
  const list = [{ id: "seed-a", title: "Seed", body: "a", tags: [], project: "aide" },
    { id: "s1", title: "Mine", body: "b", tags: ["x"], project: "frank" }];
  assert.deepEqual(removeSnippet(list, "seed-a").map((s) => s.id), ["s1"]);
  const edited = updateSnippet(list, "s1", { title: " Mine2 ", body: "b2", tags: ["y"] })!;
  assert.equal(edited[1].title, "Mine2");
  assert.equal(edited[1].project, "frank");
  assert.equal(updateSnippet(list, "gone", { title: "t", body: "b", tags: [] }), null);
});
import { sharedMoveTargets, isSharedFolder, isTextName, formatSize, isPlainFilename } from "../src/lib/files.ts";

test("shared folders: move targets exclude current, guard rejects others", () => {
  assert.deepEqual(sharedMoveTargets("incoming"), ["incoming/read", "approved", "archive"]);
  assert.deepEqual(sharedMoveTargets("archive"), []);
  assert.equal(isSharedFolder("scratch"), false);
  assert.equal(isSharedFolder("../etc"), false);
});
test("file helpers: size, text ext, plain filename", () => {
  assert.equal(formatSize(512), "512 B");
  assert.equal(formatSize(1536), "1.5 KB");
  assert.equal(formatSize(802501), "784 KB");
  assert.equal(isTextName("notes.MD"), true);
  assert.equal(isTextName("logo.png"), false);
  assert.equal(isPlainFilename("a b.md"), true);
  assert.equal(isPlainFilename("../secret"), false);
  assert.equal(isPlainFilename("a/b"), false);
});
test("validator: shared root must be whitelisted", () => {
  const base = { schema_version: 1, project: { name: "X", slug: "x", root: "C:\\srv\\workspace\\X" } };
  assert.equal(validateConfig({ ...base, shared: { root: "C:\\srv\\shared" } }).ok, false);
  assert.equal(validateConfig({ ...base, extra_roots: ["C:\\srv\\shared"],
    shared: { root: "C:\\srv\\shared" } }).ok, true);
});
import { renderMarkdown, isMarkdownName } from "../src/lib/markdown.ts";
import { stripTxtMarker, tabMoveTargets } from "../src/lib/files.ts";

test("markdown render: headings/tasks/code, escapes raw HTML + bad links", () => {
  const html = renderMarkdown("# Hi **there**\n- [x] done\n- [ ] open\n```\n<script>x</script>\n```\n[ok](https://example.com) [no](javascript:alert(1))\n");
  assert.match(html, /<h1>Hi <strong>there<\/strong><\/h1>/);
  assert.match(html, /✓ done/); assert.match(html, /○ open/);
  assert.match(html, /&lt;script&gt;/); assert.doesNotMatch(html, /<script>/);
  assert.match(html, /href="https:\/\/example\.com"/);
  assert.doesNotMatch(html, /href="javascript:/);
  assert.equal(isMarkdownName("Lore.MD"), true);
  assert.equal(isMarkdownName("a.png"), false);
});
test("stripTxtMarker + tabMoveTargets", () => {
  assert.equal(stripTxtMarker("run.cmd.txt"), "run.cmd");
  assert.equal(stripTxtMarker("notes.md"), null);
  const tabs = [{ name: "A", readonly: false }, { name: "B", readonly: true }, { name: "C", readonly: false }];
  assert.deepEqual(tabMoveTargets(tabs, "A").map((t) => t.name), ["C"]);
});
import { isImageName, isSafeSubdir, joinSubdir, parentSubdir } from "../src/lib/files.ts";
test("image names + safe subdir navigation", () => {
  assert.equal(isImageName("contact-sheet.PNG"), true);
  assert.equal(isImageName("notes.md"), false);
  assert.equal(isSafeSubdir(""), true);
  assert.equal(isSafeSubdir("Moonveil/sub"), true);
  assert.equal(isSafeSubdir("../etc"), false);
  assert.equal(isSafeSubdir("a\\b"), false);
  assert.equal(joinSubdir("Moonveil", "x.png"), "Moonveil/x.png");
  assert.equal(parentSubdir("a/b"), "a");
  assert.equal(parentSubdir("a"), "");
});

import { parsePreviewLayout, togglePreviewLayout, shouldClosePreview, hasUnsavedEdits } from "../src/lib/preview.ts";
test("preview layout: modal default, split remembered value, toggle", () => {
  assert.equal(parsePreviewLayout(null), "modal");
  assert.equal(parsePreviewLayout("bogus"), "modal");
  assert.equal(parsePreviewLayout("split"), "split");
  assert.equal(togglePreviewLayout("modal"), "split");
  assert.equal(togglePreviewLayout("split"), "modal");
});
test("preview close: Esc only when open; unsaved edit detection", () => {
  assert.equal(shouldClosePreview("Escape", true), true);
  assert.equal(shouldClosePreview("Escape", false), false);
  assert.equal(shouldClosePreview("Enter", true), false);
  assert.equal(hasUnsavedEdits("edit", "changed", "orig"), true);
  assert.equal(hasUnsavedEdits("edit", "orig", "orig"), false);
  assert.equal(hasUnsavedEdits("render", "changed", "orig"), false);
  assert.equal(hasUnsavedEdits("edit", null, "orig"), false);
});

import { slugifyName, isShellProgram as isShell, deployReady, unreadCount, nowText, finishedToast } from "../src/lib/actions.ts";
test("M5 slugify + shell guard", () => {
  assert.equal(slugifyName("LoreCodex → dagon"), "lorecodex-dagon");
  assert.equal(slugifyName("Git status"), "git-status");
  assert.equal(isShell("C:\\Windows\\System32\\cmd.exe"), true);
  assert.equal(isShell("powershell"), true);
  assert.equal(isShell("git"), false);
});
test("M5 deploy gate + unread + now + finished toast", () => {
  assert.equal(deployReady({}, "LoreCodex → dagon"), false);
  assert.equal(deployReady({ "LoreCodex → dagon": true }, "LoreCodex → dagon"), true);
  assert.equal(unreadCount([{ id: "1", read: false }, { id: "2", read: true }]), 1);
  const run = [{ id: "j1", label: "Run tests", status: "running", log_name: "run-x.log" }];
  assert.equal(nowText(run), "Run tests");
  assert.equal(nowText([]), "Nothing running. Breathe.");
  assert.match(finishedToast(run, [{ ...run[0], status: "done" }]) ?? "", /Run tests: done/);
  assert.equal(finishedToast(run, run), null);
});
test("validator: shell action + bad deploy target refused", () => {
  const base = { schema_version: 1, project: { name: "X", slug: "x", root: "C:\\x" } };
  assert.equal(validateConfig({ ...base,
    actions: [{ name: "Bad", command: ["powershell", "-c", "ls"] }] }).ok, false);
  assert.equal(validateConfig({ ...base,
    deploy: [{ name: "D", target: "dagon:relative", newer_only: true, confirm: true, dry_run_first: true }] }).ok, false);
  assert.equal(validateConfig({ ...base,
    deploy: [{ name: "D", target: "dagon:/usr/share/nginx/html/cd-lore", newer_only: true, confirm: true, dry_run_first: true, ssh_key: "C:\\srv\\.local\\dagon.key" }] }).ok, true);
});

import { parseSettings, shortcutFor, emptyState, loadingLabel,
  toastAutoDismissMs, SHORTCUT_HELP, UI_TABS, APP_VERSION } from "../src/lib/polish.ts";
test("M7 settings parse: defaults, valid, garbage refused to defaults", () => {
  assert.deepEqual(parseSettings(null), { theme: "system", density: "comfortable" });
  assert.deepEqual(parseSettings('{"theme":"dark","density":"compact"}'),
    { theme: "dark", density: "compact" });
  assert.deepEqual(parseSettings('{"theme":"neon","density":"huge"}'),
    { theme: "system", density: "comfortable" });
  assert.deepEqual(parseSettings("not json"), { theme: "system", density: "comfortable" });
});
test("M7 shortcuts: tabs/capture/done/skip/settings/refresh, typing guard", () => {
  assert.deepEqual(shortcutFor({ key: "1", ctrlKey: true }), { type: "tab", tab: "checklist" });
  assert.deepEqual(shortcutFor({ key: "6", metaKey: true }), { type: "tab", tab: "settings" });
  assert.equal(shortcutFor({ key: "8", ctrlKey: true }), null);
  assert.deepEqual(shortcutFor({ key: "k", ctrlKey: true, typing: true }), { type: "focus-capture" });
  assert.deepEqual(shortcutFor({ key: "d", altKey: true }), { type: "done" });
  assert.deepEqual(shortcutFor({ key: "S", altKey: true }), { type: "skip" });
  assert.deepEqual(shortcutFor({ key: ",", ctrlKey: true }), { type: "settings" });
  assert.deepEqual(shortcutFor({ key: "?", typing: false }), { type: "settings" });
  assert.equal(shortcutFor({ key: "?", typing: true }), null);
  assert.deepEqual(shortcutFor({ key: "r", ctrlKey: true, altKey: true }), { type: "refresh" });
  assert.equal(shortcutFor({ key: "r", ctrlKey: true }), null); // plain Ctrl+R left alone
  assert.equal(shortcutFor({ key: "d" }), null);
  assert.equal(UI_TABS.length, 6);
  assert.ok(SHORTCUT_HELP.length >= 5 && SHORTCUT_HELP.every((h) => h.keys && h.does));
});
test("M7 empty/loading/toast copy", () => {
  for (const k of ["checklist", "files", "shared-incoming", "snippets", "agents",
    "actions", "deploy", "jobs", "notifications", "bogus"])
    assert.ok(emptyState(k).length > 10, k);
  assert.notEqual(emptyState("shared-incoming"), emptyState("shared-outgoing"));
  assert.equal(loadingLabel("Files"), "Loading Files…");
  assert.equal(toastAutoDismissMs("error"), null); // errors stay until dismissed
  assert.ok((toastAutoDismissMs("success") ?? 0) > 0);
  assert.match(APP_VERSION, /^\d+\.\d+\.\d+$/);
});

import { undoFailure } from "../src/lib/undo.ts";

test("Undo keeps a retry for collisions but never repeats committed or uncertain moves", () => {
  assert.equal(undoFailure("Destination already exists.").retry, true);
  assert.equal(undoFailure("Change committed. Restored file. Refresh failed: busy").retry, false);
  assert.equal(undoFailure(new Error("Check move state. Verification failed.")).retry, false);
  assert.equal(undoFailure("Move failed: collision").message, "Move failed: collision");
});
