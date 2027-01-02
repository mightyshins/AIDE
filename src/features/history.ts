import { ask, createDialog, esc } from "../components/dom";
import { ui } from "../core/state";
import { loadShared, loadTabFiles } from "../services/listings";
import { dirtyPreview } from "../components/preview";

type Row = {
  id: string;
  when: string;
  reason: string;
  path: string;
  phase: string;
  detail: string;
  undo: boolean;
  reconcile: boolean;
  cleanup: string | null;
  retire: boolean;
};
type History = { warning: string | null; rows: Row[] };

export async function openHistory() {
  const invoke = ui.invokeFn;
  const slug = ui.current.slug;
  const dialog = createDialog("handoff");
  dialog.style.width = "min(780px, 94vw)";
  dialog.innerHTML = `<div class="handoffFoot"><h2>Operation history</h2>
    <button class="mini" id="historyRefresh">Refresh</button>
    <button class="mini" id="historyClose">Close</button></div>
    <p role="status"></p><section style="overflow:auto;max-height:62vh;overflow-wrap:anywhere"></section>`;
  document.body.appendChild(dialog);
  const status = dialog.querySelector("p")!;
  const list = dialog.querySelector("section")!;
  const refresh = dialog.querySelector<HTMLButtonElement>("#historyRefresh")!;
  dialog.querySelector<HTMLButtonElement>("#historyClose")!.onclick = () => dialog.close();
  dialog.showModal();
  if (!invoke) {
    status.textContent = "Operation history is available in the desktop app.";
    refresh.disabled = true;
    return;
  }
  const call = invoke;
  let changed = false;
  dialog.addEventListener("close", () => {
    if (!changed || slug !== ui.current.slug) return;
    if (ui.tab === "files") void loadTabFiles();
    if (ui.tab === "shared") void loadShared();
  });

  async function load(message = "") {
    refresh.disabled = true;
    list.replaceChildren();
    status.textContent = "Reading history…";
    try {
      const data: History = await call("operation_history", { slug });
      if (!dialog.open || slug !== ui.current.slug) return;
      status.textContent = [message, data.warning && "Journal needs repair. Changes blocked. " + data.warning,
        !data.rows.length && "No operations recorded yet."].filter(Boolean).join(" ");
      const eligible = data.rows.filter(r => r.cleanup);
      const retiring = data.rows.filter(r => r.retire);
      const rowStyle = (i: number) => "padding:10px;background:" + (i % 2 ? "rgba(128,128,128,.1)" : "transparent");
      list.innerHTML = `<h3>Recovery files · 30 days or older (${eligible.length})</h3>
        ${eligible.map((r, i) => `<div style="${rowStyle(i)}"><label><input class="cleanup-item" type="checkbox" value="${r.id}"> ${esc(r.cleanup!)}</label></div>`).join("")}
        ${eligible.length ? '<button class="mini" id="removeSelected" disabled>Remove selected</button>' : ""}
        <h3>History records · 30 days or older (${retiring.length})</h3>
        ${retiring.map((r, i) => `<div style="${rowStyle(i)}"><label><input class="retire-item" type="checkbox" value="${r.id}"> ${esc(r.reason)} · ${esc(r.path)}</label></div>`).join("")}
        ${retiring.length ? '<button class="mini" id="retireSelected" disabled>Retire selected</button>' : ""}
        <h3>Recent operations</h3>
        ${data.rows.map((r, i) => `<article style="${rowStyle(i)}">
          <strong>${esc(r.reason)}</strong> · ${esc(r.phase)} · ${esc(new Date(r.when).toLocaleString())}
          <div>${esc(r.path)}</div><div>${esc(r.detail)}</div>
          ${r.undo ? `<button class="mini" data-undo="${r.id}">Undo</button>` : ""}
          ${r.reconcile ? `<button class="mini" data-check="${r.id}">Verify and record</button>` : ""}
        </article>`).join("")}`;
      async function act(command: string, args: Record<string, unknown>, success: string) {
        if (slug !== ui.current.slug || !dialog.open) return;
        if (dirtyPreview()) {
          status.textContent = "Save or discard the draft before changing files.";
          return;
        }
        list.inert = true;
        refresh.disabled = true;
        try {
          await call(command, { slug, ...args });
          changed = true;
          if (ui.lastUndo?.ids?.includes(String(args.id))) ui.lastUndo = null;
          await load(success);
        } catch (e) {
          await load(String(e));
        } finally {
          list.inert = false;
        }
      }
      list.querySelectorAll<HTMLButtonElement>("button[data-undo],button[data-check]").forEach(button => {
        button.onclick = () => {
          const reconcile = !!button.dataset.check;
          void act("recover_operation", { id: button.dataset.check ?? button.dataset.undo, reconcile },
            reconcile ? "Operation verified and recorded." : "Undo recorded.");
        };
      });
      const remove = list.querySelector<HTMLButtonElement>("#removeSelected");
      const retire = list.querySelector<HTMLButtonElement>("#retireSelected");
      const selectedCleanup = () => eligible.filter(r =>
        list.querySelector<HTMLInputElement>(`input.cleanup-item[value="${r.id}"]`)?.checked);
      const selectedRetirement = () => retiring.filter(r =>
        list.querySelector<HTMLInputElement>(`input.retire-item[value="${r.id}"]`)?.checked);
      list.onchange = () => {
        if (remove) remove.disabled = !selectedCleanup().length;
        if (retire) retire.disabled = !selectedRetirement().length;
      };
      if (remove) {
        remove.onclick = async () => {
          const items = selectedCleanup().map(r => [r.id, r.cleanup]);
          if (!items.length) return;
          const accepted = await ask(`Permanently remove ${items.length} recovery files?`,
            items.map(([, path], i) => `${i + 1}. ${path}`).join("\n"), "Remove permanently", true);
          if (accepted) await act("cleanup_operations", { items }, "Cleanup recorded.");
        };
      }
      if (retire) {
        retire.onclick = async () => {
          const selected = selectedRetirement();
          if (!selected.length) return;
          const accepted = await ask(`Retire ${selected.length} history records?`,
            selected.map((row, index) => `${index + 1}. ${row.reason} · ${row.path}`).join("\n"),
            "Retire records", true);
          if (accepted) await act("retire_operations",
            { items: selected.map(row => [row.id, row.path]) }, "History retirement recorded.");
        };
      }
    } catch (e) {
      status.textContent = "Cannot read operation history. " + String(e);
    } finally {
      refresh.disabled = false;
    }
  }
  refresh.onclick = () => void load();
  await load();
}
