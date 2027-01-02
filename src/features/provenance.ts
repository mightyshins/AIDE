import { createDialog, esc } from "../components/dom";
import { ui } from "../core/state";

type Row = {
  utc: string; actor: string; tool: string | null; model: string | null;
  surface: string; action: string; status: string; paths: string[];
  hashes: string[]; operation: string | null;
};
type Verification = {
  enabled: boolean; verified: boolean; degraded: boolean;
  message: string; pending_operations: number; events: Row[];
};

export async function openProvenance() {
  const slug = ui.current.slug;
  const dialog = createDialog("handoff");
  dialog.style.width = "min(820px, 94vw)";
  dialog.innerHTML = `<div class="handoffFoot"><h2>Provenance verification</h2>
    <button class="mini" id="provenanceRefresh">Verify again</button>
    <button class="mini" id="provenanceClose">Close</button></div>
    <p role="status"></p><section style="overflow:auto;max-height:62vh;overflow-wrap:anywhere"></section>`;
  document.body.appendChild(dialog);
  const status = dialog.querySelector("p")!;
  const list = dialog.querySelector("section")!;
  const refresh = dialog.querySelector<HTMLButtonElement>("#provenanceRefresh")!;
  dialog.querySelector<HTMLButtonElement>("#provenanceClose")!.onclick = () => dialog.close();
  dialog.showModal();
  async function load() {
    refresh.disabled = true;
    list.replaceChildren();
    status.textContent = "Verifying provenance chain…";
    try {
      if (!ui.invokeFn) throw new Error("Verification is available in the desktop app.");
      const result: Verification = await ui.invokeFn("verify_provenance", { slug });
      if (!dialog.open || slug !== ui.current.slug) return;
      status.textContent = `${result.verified ? "Verified. " : result.degraded ? "Degraded. Read only. " : ""}${result.message}`;
      list.innerHTML = `<h3>Events (${result.events.length})</h3>${result.events.map((row, index) =>
        `<article style="padding:10px;background:${index % 2 ? "rgba(128,128,128,.1)" : "transparent"}">
          <strong>${esc(row.action)}</strong> · ${esc(row.status)} · ${esc(new Date(row.utc).toLocaleString())}
          <div>${esc(row.actor)} · ${esc(row.surface)}${row.tool ? ` · ${esc(row.tool)}` : ""}${row.model ? ` · ${esc(row.model)}` : ""}</div>
          ${row.paths.map(path => `<div>${esc(path)}</div>`).join("")}
          ${row.hashes.map(hash => `<div>SHA-256: ${esc(hash)}</div>`).join("")}
        </article>`).join("")}`;
    } catch (error) {
      status.textContent = `Degraded. Read only. Cannot verify provenance: ${String(error)}`;
    } finally {
      refresh.disabled = false;
    }
  }
  refresh.onclick = () => void load();
  await load();
}
