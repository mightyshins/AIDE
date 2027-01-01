export const esc = (s: string) => s.replace(/[&<>"']/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));

export const app = document.querySelector<HTMLDivElement>("#app")!;

export function createDialog(className = "") {
  const dialog = document.createElement("dialog");
  dialog.className = className;
  dialog.addEventListener("keydown", event => {
    if (event.key === "Enter" && event.target instanceof Element && event.target.closest(".dangerAction")) {
      event.preventDefault();
    }
  });
  dialog.addEventListener("close", () => dialog.remove(), { once: true });
  return dialog;
}

let decisionId = 0;

export function ask(title: string, body: string, verb: string, danger = false, notice = false) {
  const dialog = createDialog("handoff decision");
  const id = "decision-" + ++decisionId;
  const origin = document.activeElement;
  dialog.setAttribute("aria-labelledby", id);
  dialog.setAttribute("aria-describedby", id + "-detail");
  dialog.innerHTML = `<form method="dialog">
    <h2 id="${id}">${esc(title)}</h2>
    <p id="${id}-detail">${esc(body)}</p>
    <div class="handoffFoot">
      ${notice ? "" : '<button value="cancel">Cancel</button>'}
      <button value="accept" class="${danger ? "dangerAction" : "mini on"}">${esc(verb)}</button>
    </div></form>`;
  const buttons = Array.from(dialog.querySelectorAll("button"));
  const accept = buttons[buttons.length - 1];
  (danger ? buttons[0] : accept).autofocus = true;
  dialog.addEventListener("keydown", event => {
    if (event.key === "Tab") {
      event.preventDefault();
      const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
      buttons[(index + (event.shiftKey ? -1 : 1) + buttons.length) % buttons.length].focus();
    }
  });
  document.body.append(dialog);
  return new Promise<boolean>(resolve => {
    dialog.onclose = () => {
      if (origin instanceof HTMLElement && origin.isConnected) origin.focus({preventScroll:true});
      resolve(dialog.returnValue === "accept");
    };
    dialog.showModal();
  });
}

export function showError(title: string, body: string) {
  return ask(title, body, "Close", false, true);
}
