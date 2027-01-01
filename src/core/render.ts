// Feature handlers request a synchronous refresh without importing the shell.
let redraw: () => void;

export function render() {
  redraw();
}

export function connectRenderer(draw: () => void) {
  redraw = draw;
}
