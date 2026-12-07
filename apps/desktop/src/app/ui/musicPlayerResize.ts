const sizeKey = "cirvo.musicPlayer.size";
const directions = ["n", "s", "w", "e", "nw", "ne", "sw", "se"];

export function attachMusicResize(dialog: HTMLDialogElement, place: (x: number, y: number) => void) {
  const dimension = (key: string) => "--music-" + key;
  const mode = () => dialog.hasAttribute("data-compact") ? "compact" : "full";
  const sizes: Record<string, number> = {};
  try {
    const saved = JSON.parse(localStorage.getItem(sizeKey) || "{}");
    for (const key of ["compact-width", "compact-height", "full-width", "full-height"]) {
      if (Number.isFinite(saved?.[key]) && saved[key] > 0) {
        sizes[key] = saved[key];
        dialog.style.setProperty(dimension(key), saved[key] + "px");
      }
    }
  } catch { /* Storage is optional in private sessions. */ }

  function size(axis: string, value: number) {
    const key = mode() + "-" + axis;
    const minimum = axis === "width" ? parseFloat(getComputedStyle(dialog).minWidth) : 0;
    sizes[key] = Math.round(Math.max(Number.isFinite(minimum) ? minimum : 0, value));
    dialog.style.setProperty(dimension(key), sizes[key] + "px");
  }
  for (const edge of directions) {
    const handle = document.createElement("i");
    handle.dataset.resize = edge;
    handle.setAttribute("aria-hidden", "true");
    dialog.append(handle);
    let start: { id: number; x: number; y: number; rect: DOMRect } | undefined;
    handle.onpointerdown = event => {
      if (!event.isPrimary || event.button !== 0) return;
      event.preventDefault();
      start = {id: event.pointerId, x: event.clientX, y: event.clientY, rect: dialog.getBoundingClientRect()};
      handle.setPointerCapture(event.pointerId);
    };
    handle.onpointermove = event => {
      if (!start || event.pointerId !== start.id) return;
      const {rect, x, y} = start;
      const dx = event.clientX - x, dy = event.clientY - y;
      const top = (document.querySelector(".window-frame")?.getBoundingClientRect().bottom ?? 0) + 6;
      if (edge.includes("w")) size("width", Math.max(1, Math.min(rect.right - 6, rect.width - dx)));
      if (edge.includes("e")) size("width", Math.max(1, Math.min(innerWidth - 6 - rect.left, rect.width + dx)));
      if (edge.includes("n")) size("height", Math.max(1, Math.min(rect.bottom - top, rect.height - dy)));
      if (edge.includes("s")) size("height", Math.max(1, Math.min(innerHeight - 6 - rect.top, rect.height + dy)));
      const next = dialog.getBoundingClientRect();
      place(edge.includes("w") ? rect.right - next.width : rect.left, edge.includes("n") ? rect.bottom - next.height : rect.top);
    };
    handle.onlostpointercapture = () => {
      start = undefined;
      try { localStorage.setItem(sizeKey, JSON.stringify(sizes)); } catch { /* Keep in-session sizes. */ }
    };
  }
}
