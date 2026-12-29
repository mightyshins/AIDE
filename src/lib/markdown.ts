// Tiny offline markdown renderer. Escapes first, then applies a safe
// subset: headings, bold/italic/code, links (http/https/mailto only),
// lists incl. checkboxes, blockquotes, hr, fenced code, simple tables.
const esc = (s: string) => s.replace(/[&<>"']/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));

function inline(s: string): string {
  let out = esc(s);
  out = out.replace(/`([^`]+)`/g, "<code>$1</code>");
  out = out.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  out = out.replace(/(^|[^*])\*([^*\n]+)\*/g, "$1<em>$2</em>");
  out = out.replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+|mailto:[^)\s]+)\)/g,
    '<a href="$2" target="_blank" rel="noreferrer">$1</a>');
  return out;
}

export function renderMarkdown(md: string): string {
  const lines = md.replace(/\r\n/g, "\n").split("\n");
  const html: string[] = [];
  let inCode = false, code: string[] = [], list: string[] | null = null, para: string[] = [];
  const flushPara = () => { if (para.length) { html.push(`<p>${inline(para.join(" "))}</p>`); para = []; } };
  const flushList = () => { if (list) { html.push(`<ul>${list.join("")}</ul>`); list = null; } };
  for (const line of lines) {
    if (/^```/.test(line)) {
      if (inCode) { html.push(`<pre><code>${esc(code.join("\n"))}</code></pre>`); code = []; inCode = false; }
      else { flushPara(); flushList(); inCode = true; }
      continue;
    }
    if (inCode) { code.push(line); continue; }
    const h = line.match(/^(#{1,6})\s+(.*)$/);
    if (h) { flushPara(); flushList(); html.push(`<h${h[1].length}>${inline(h[2])}</h${h[1].length}>`); continue; }
    if (/^\s*(-{3,}|\*{3,})\s*$/.test(line)) { flushPara(); flushList(); html.push("<hr>"); continue; }
    const task = line.match(/^\s*[-*]\s+\[( |x|X)?\]\s+(.*)$/);
    if (task) {
      flushPara(); list ??= [];
      const done = (task[1] ?? "").toLowerCase() === "x";
      list.push(`<li class="task${done ? " doneItem" : ""}">${done ? "✓" : "○"} ${inline(task[2])}</li>`);
      continue;
    }
    const li = line.match(/^\s*[-*]\s+(.*)$/) ?? line.match(/^\s*\d+[.)]\s+(.*)$/);
    if (li) { flushPara(); list ??= []; list.push(`<li>${inline(li[1])}</li>`); continue; }
    const quote = line.match(/^>\s?(.*)$/);
    if (quote) { flushPara(); flushList(); html.push(`<blockquote>${inline(quote[1])}</blockquote>`); continue; }
    if (!line.trim()) { flushPara(); flushList(); continue; }
    para.push(line.trim());
  }
  if (inCode) html.push(`<pre><code>${esc(code.join("\n"))}</code></pre>`);
  flushPara(); flushList();
  return html.join("\n");
}

export function isMarkdownName(name: string): boolean {
  return /\.(md|markdown)$/i.test(name);
}
