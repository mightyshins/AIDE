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

/** Rotate an intact task block to the last eligible open sibling. */
export function applySkip(md: string): string | null {
  const newline = md.includes("\r\n") ? "\r\n" : "\n";
  const lines = md.split(newline);
  const open = parseChecklist(md).filter(i => !i.done);
  if (open.length < 2) return null;
  const start = open[0].line;
  const depth = (n: number) => lines[n].search(/\S/);
  const heading = (n: number) => /^\s*#+\s/.test(lines[n]);
  const eligible = new Set(open.map(item => item.line));
  let last = start;
  for (let n = start + 1; n < lines.length; n++) {
    if (depth(n) < 0) continue;
    if (depth(start) && (heading(n) || depth(n) < depth(start))) break;
    if (depth(n) === depth(start) && eligible.has(n)) last = n;
  }
  if (last === start) return null;
  function endOf(n: number) {
    let end = n + 1;
    for (let i = end; i < lines.length; i++) {
      if (depth(i) < 0) continue;
      if (heading(i) || depth(i) <= depth(n)) break;
      end = i + 1;
    }
    return end;
  }
  const stop = endOf(last);
  const block = lines.splice(start, endOf(start) - start);
  lines.splice(stop - block.length, 0, ...block);
  return lines.join(newline);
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
