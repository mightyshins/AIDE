import { renderMarkdown } from "./markdown";

const escapeText = (s: string) => s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

// Colour only escaped text; never interpolate a Markdown token as HTML.
export function highlightMarkdown(text: string) {
  let fenced = false;
  return text.split("\n").map(line => {
    const safe = escapeText(line);
    if (/^```/.test(line)) { fenced = !fenced; return `<b>${safe}</b>`; }
    if (fenced) return `<i>${safe}</i>`;
    if (/^#{1,6}\s/.test(line)) return `<strong>${safe}</strong>`;
    return safe.replace(/(`[^`]*`|\*\*[^*]+\*\*|\[[^\]]+\]\([^)]+\)|^\s*(?:&gt;|[-*+] |\d+\. |SEE:)|\[[xX ]\]|\*[^*]+\*)/g,
      word => word.startsWith("`") ? `<i>${word}</i>` : `<b>${word}</b>`);
  }).join("\n");
}

export function markdownEditor(text: string, rich: boolean) {
  if (!rich) return `<div class="sourceStack"><pre aria-hidden="true" class="syntaxMd"></pre>
    <textarea id="editor" aria-label="Markdown source" class="editor" wrap="off" spellcheck="false">${escapeText(text)}</textarea></div>`;
  return `<div class="chips richTools" aria-label="Markdown formatting">
    <button class="mini" data-format="bold"><b>Bold</b></button>
    <button class="mini" data-format="italic"><i>Italic</i></button>
    <button class="mini" data-format="h2">Heading</button>
    <button class="mini" data-format="p">Paragraph</button>
    <button class="mini" data-format="insertUnorderedList">List</button>
  </div><div class="md richBody" role="textbox" aria-label="Edit rendered Markdown" aria-multiline="true" contenteditable="true"></div>
  <textarea id="editor" hidden></textarea>`;
}

// Keep the original Markdown of untouched blocks, including line breaks,
// indentation, task markers and fence language. Only convert changed blocks.
function blocks(text: string) {
  const result: string[] = [];
  let fenced = false;
  for (const line of text.split(/\r?\n/)) {
    if (fenced) result[result.length - 1] += "\n" + line;
    else result.push(line);
    if (line.startsWith("```")) fenced = !fenced;
  }
  return result;
}

function asMarkdown(node: Node): string {
  if (node.nodeType === Node.TEXT_NODE) return (node.textContent ?? "").replaceAll("\u00a0", " ");
  if (!(node instanceof HTMLElement)) return "";
  const children = Array.from(node.childNodes).map(asMarkdown);
  const body = children.join("");
  const tag = node.tagName;
  if (/^H[1-6]$/.test(tag)) return "#".repeat(Number(tag[1])) + " " + body;
  switch (tag) {
    case "BR": return node.parentElement?.childNodes.length === 1 ? "" : "\n";
    case "STRONG": case "B": return "**" + body + "**";
    case "I": case "EM": return "*" + body + "*";
    case "A": return "[" + body + "](" + node.getAttribute("href") + ")";
    case "CODE": return "`" + body + "`";
    case "HR": return "---";
    case "PRE": return "```" + (node.dataset.language ?? "") + "\n" + node.innerText + "\n```";
    case "BLOCKQUOTE": return body.split("\n").map(line => "> " + line).join("\n");
    case "OL": case "UL": return children.join("\n");
    case "LI": {
      const task = body.match(/^([✓○])\s*(.*)$/);
      return task ? "- [" + (task[1] === "✓" ? "x" : " ") + "] " + task[2] : (node.dataset.prefix ?? "- ") + body;
    }
    case "DIV": case "P": return Array.from(node.childNodes).map((child, i) =>
      (i > 0 && child instanceof HTMLElement && ["DIV", "P"].includes(child.tagName) ? "\n" : "") + children[i]).join("");
    default: return body;
  }
}

type InsertChoice = {title:string; body:string; project:string};
let choices:()=>InsertChoice[] = ()=>[];
export function setSnippetSource(source:()=>InsertChoice[]) { choices=source; }

function bindInsertion(input:HTMLTextAreaElement) {
  const rich=input.parentElement?.querySelector<HTMLElement>(".richBody");
  const target=rich ?? input;
  const button=document.createElement("button");
  button.type="button";
  button.className="mini insertSnippet";
  button.textContent="Insert snippet";
  const anchor=rich?.previousElementSibling ?? input.closest(".sourceStack") ?? input;
  anchor.before(button);
  button.onmousedown=e=>e.preventDefault();
  button.onclick=()=>{
    const start=input.selectionStart, end=input.selectionEnd;
    const selection=window.getSelection();
    const range=rich && selection?.rangeCount && rich.contains(selection.getRangeAt(0).commonAncestorContainer)
      ? selection.getRangeAt(0).cloneRange() : null;
    const dialog=document.createElement("dialog");
    dialog.className="taskMenu";
    dialog.innerHTML='<h2>Insert snippet</h2><input type="search" aria-label="Find snippet" placeholder="Find snippet" autofocus><ul class="rows"></ul><button type="button">Cancel</button>';
    document.body.append(dialog);
    const query=dialog.querySelector("input")!;
    const list=dialog.querySelector("ul")!;
    dialog.onclose=()=>dialog.remove();
    dialog.querySelector("button")!.onclick=()=>dialog.close();
    function draw(){
      list.replaceChildren();
      for(const s of choices().filter(x=>x.title.toLowerCase().includes(query.value.toLowerCase()))){
        const row=document.createElement("li");
        const insert=document.createElement("button");
        insert.type="button";
        insert.textContent=s.title+" · "+(s.project||"Global");
        insert.onclick=()=>{
          dialog.close();
          if(!target.isConnected)return;
          target.focus();
          if(rich){
            const sel=window.getSelection();
            if(range && sel){sel.removeAllRanges();sel.addRange(range);}
            else if(sel){sel.selectAllChildren(rich);sel.collapseToEnd();}
            document.execCommand("insertText",false,s.body);
          } else {
            input.setRangeText(s.body,start,end,"end");
            input.dispatchEvent(new Event("input",{bubbles:true}));
          }
        };
        row.append(insert);list.append(row);
      }
      if(!list.children.length) list.textContent="No matching project or global snippets.";
    }
    query.oninput=draw;
    draw();dialog.showModal();
  };
}

export function bindMarkdownEditor(app: HTMLElement, text: string, changed: (value: string) => void) {
  const input = app.querySelector<HTMLTextAreaElement>("#editor")!;
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  input.value = text;
  bindInsertion(input);
  const source = app.querySelector<HTMLElement>(".sourceStack pre");
  if (source) {
    const scroll = () => { source.scrollTop = input.scrollTop; source.scrollLeft = input.scrollLeft; };
    const paint = () => { source.innerHTML = highlightMarkdown(input.value) + "\n"; scroll(); };
    input.onscroll = scroll;
    input.oninput = () => { paint(); changed(input.value.replace(/\r?\n/g, eol)); };
    paint();
    return;
  }
  const editor = app.querySelector<HTMLElement>(".richBody");
  if (!editor) { input.oninput = () => changed(input.value.replace(/\r?\n/g, eol)); return; }
  const original = new WeakMap<Node, { html: string; raw: string }>();

  for (const raw of blocks(text)) {
    const template = document.createElement("template");
    template.innerHTML = renderMarkdown(raw) || "<p><br></p>";
    const el = template.content.firstElementChild as HTMLElement;
    if (el.tagName === "P" && !raw.trim()) el.innerHTML = "<br>";
    if (el.tagName === "PRE") el.dataset.language = raw.split("\n")[0].slice(3);
    if (el.tagName === "UL") {
      const item = el.querySelector("li")!;
      item.dataset.prefix = raw.match(/^\s*(?:[-*]|\d+[.)])\s+/)?.[0] ?? "- ";
      const last = editor.lastElementChild;
      if (last?.tagName === "UL") {
        last.append(item);
        original.set(item, { raw, html: item.outerHTML });
        continue;
      }
      original.set(item, { raw, html: item.outerHTML });
    }
    editor.append(el);
    original.set(el, { raw, html: el.outerHTML });
  }
  function serialize(node: Node): string {
    const initial = original.get(node);
    if (node instanceof HTMLElement && initial?.html === node.outerHTML) return initial.raw;
    if (node instanceof HTMLUListElement) return Array.from(node.childNodes).map(serialize).join("\n");
    return asMarkdown(node);
  }
  editor.oninput = () => {
    input.value = Array.from(editor.childNodes).map(serialize).join("\n");
    changed(input.value.replace(/\r?\n/g, eol));
  };
  editor.onpaste = event => {
    event.preventDefault();
    document.execCommand("insertText", false, event.clipboardData?.getData("text/plain") ?? "");
  };
  editor.ondrop = event => event.preventDefault();
  editor.onclick = e => { if ((e.target as Element).closest("a")) e.preventDefault(); };
  app.querySelectorAll<HTMLButtonElement>("[data-format]").forEach(button => {
    button.onmousedown = event => event.preventDefault();
    button.onclick = () => {
      editor.focus();
      const fmt = button.dataset.format!;
      if (fmt === "h2" || fmt === "p") document.execCommand("formatBlock", false, fmt);
      else document.execCommand(fmt);
    };
  });
}