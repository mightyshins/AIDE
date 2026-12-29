export interface ChecklistItem { text: string; done: boolean; line: number }

const ITEM = /^(\s*-\s*\[)( |x|X)?(\]\s*)(.*)$/;

export function parseChecklist(md: string): ChecklistItem[] {
  const out: ChecklistItem[] = [];
  md.split(/\r?\n/).forEach((raw, i) => {
    const m = raw.match(ITEM);
    if (m) out.push({ text: m[4].trim(), done: (m[2] ?? "").toLowerCase() === "x", line: i });
  });
  return out;
}
export function nextItem(items: ChecklistItem[]): ChecklistItem | null {
  return items.find((i) => !i.done) ?? null;
}
export function progress(items: ChecklistItem[]): { done: number; total: number } {
  return { done: items.filter((i) => i.done).length, total: items.length };
}

/** Mark first unchecked item done. Returns new md, or null if nothing to do. */
export function applyDone(md: string): string | null {
  const lines = md.split("\n");
  const next = nextItem(parseChecklist(md));
  if (!next) return null;
  lines[next.line] = lines[next.line].replace(ITEM, "$1x$3$4");
  return lines.join("\n");
}

/** Move first unchecked item below the following unchecked item. Null if none follows. */
export function applySkip(md: string): string | null {
  const lines = md.split("\n");
  const open = parseChecklist(md).filter((i) => !i.done);
  if (open.length < 2) return null;
  const [first, second] = open;
  const [moved] = lines.splice(first.line, 1);
  // second.line shifted up by one after splice; insert after it.
  lines.splice(second.line, 0, moved);
  return lines.join("\n");
}

/** Append a capture item under `## <section>` (created at end if missing). */
export function applyCapture(md: string, text: string, section = "Capture"): string {
  const clean = text.replace(/\s+/g, " ").trim();
  const item = `- [ ] ${clean}`;
  const lines = md.length ? md.replace(/\n+$/, "").split("\n") : [];
  const head = lines.findIndex((l) => l.trim().toLowerCase() === `## ${section}`.toLowerCase());
  if (head === -1) {
    if (lines.length) lines.push("");
    lines.push(`## ${section}`, item);
  } else {
    let at = head + 1;
    for (let i = head + 1; i < lines.length && !/^##\s/.test(lines[i]); i++) {
      if (ITEM.test(lines[i])) at = i + 1;
    }
    lines.splice(at, 0, item);
  }
  return lines.join("\n") + "\n";
}

/** "M6.md" / "m6.md" -> 6, else null. Standard-folder milestone files. */
export function milestoneNumber(filename: string): number | null {
  const m = filename.match(/^m(\d+)\.md$/i);
  return m ? parseInt(m[1], 10) : null;
}
