import { watchForeground } from "../motion";

// The queue can overflow by just a few pixels. Map input to logical rows first,
// never derive a wheel step by dividing a wheel delta by that overflow.
export function attachMusicWheel(list: HTMLOListElement, counter: HTMLElement, signal: AbortSignal) {
  const end = () => Math.max(0, list.children.length - 1);
  const clamp = (value: number) => Math.min(end(), Math.max(0, value));
  const extent = () => Math.max(0, list.scrollHeight - list.clientHeight);
  const stride = () => Math.max(1, list.firstElementChild?.getBoundingClientRect().height ?? 1);
  const rowIndex = (target: EventTarget | null): number => {
    const row = target instanceof Element ? target.closest("li") : null;
    return row?.parentElement === list ? Array.prototype.indexOf.call(list.children, row) : -1;
  };
  const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
  const reduced = () => reducedMotion.matches ||
    document.documentElement.matches("[data-reduce-motion],[data-motion-paused],[data-capture-active]");
  let cursor = 0;
  let selected: HTMLElement | null = null;
  let lastTop = list.scrollTop;
  let frame = 0, target = 0, lastTime = 0;
  let drag: { id: number; y: number; top: number; moved: boolean } | undefined;

  function select(index: number) {
    cursor = clamp(index);
    const ordinal = Math.round(cursor);
    const row = list.children.item(ordinal) as HTMLElement | null;
    if (row === selected) return;
    selected?.removeAttribute("data-center");
    selected = row;
    selected?.setAttribute("data-center", "");
    counter.textContent = row ? String(ordinal + 1) : "";
  }

  function cancel() {
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
  }
  function write(top: number) {
    list.scrollTop = top;
    lastTop = list.scrollTop;
  }

  // Keep the scrollbar, touch input and accessibility tools in control. A
  // native change (including a drag during a glide) cancels our interpolation.
  function syncScroll() {
    const top = list.scrollTop;
    if (top === lastTop) return;
    cancel();
    lastTop = top;
    const overflow = extent();
    if (overflow) select(top * end() / overflow);
  }
  list.addEventListener("scroll", syncScroll, { signal });

  // Retarget one moving viewport instead of restarting native smooth-scroll
  // on every notch. The decay is based on time, independent of display Hz.
  function glide(now: number) {
    frame = 0;
    if (list.scrollTop !== lastTop) { syncScroll(); return; }
    const gap = target - lastTop;
    const dt = Math.max(1, Math.min(64, now - lastTime));
    const distance = Math.max(1, Math.abs(gap) * (1 - Math.exp(-dt / 48)));
    if (Math.abs(gap) <= distance + .5 || reduced()) { write(target); return; }
    lastTime = now;
    const before = lastTop;
    write(lastTop + Math.sign(gap) * distance);
    if (lastTop !== before) frame = requestAnimationFrame(glide);
  }

  function move(index: number, smooth = true) {
    const overflow = extent();
    select(index);
    target = end() ? Math.round(cursor * overflow / end()) : 0;
    if (!smooth || Math.abs(target - lastTop) <= 1 || reduced()) {
      cancel();
      write(target);
    } else if (!frame) {
      lastTime = performance.now();
      frame = requestAnimationFrame(glide);
    }
  }

  const by = (delta: number) => move(Math.round(cursor) + delta);

  list.addEventListener("wheel", event => {
    if (event.ctrlKey || event.shiftKey || !event.deltaY || !end()) return;
    // Do not let the vertical tail of a sideways swipe skip a short queue.
    if (Math.abs(event.deltaX) > Math.abs(event.deltaY)) {
      if (extent()) event.preventDefault();
      return;
    }
    syncScroll();
    const height = stride();
    const precise = event.deltaMode === WheelEvent.DOM_DELTA_PIXEL && Math.abs(event.deltaY) < height;
    const step = precise ? event.deltaY / height : Math.sign(event.deltaY);
    if (precise && frame) {
      cancel();
      const overflow = extent();
      if (overflow) select(lastTop * end() / overflow);
    }
    const next = clamp(cursor + step);
    if (next !== cursor || extent()) event.preventDefault();
    if (next === cursor) return;
    move(next, !precise);
  }, { signal, passive: false });

  list.addEventListener("keydown", event => {
    const page = Math.max(1, Math.floor(list.clientHeight / stride()) - 1);
    // Wheel input can move the selection while focus stays on a row action.
    const focused = rowIndex(event.target);
    const pos = focused >= 0 ? focused : Math.round(cursor);
    const to = { ArrowUp: pos-1, ArrowDown: pos+1, PageUp: pos-page, PageDown: pos+page, Home: 0, End: end() }[event.key];
    if (to === undefined || event.altKey || event.metaKey || event.ctrlKey) return;
    event.preventDefault();
    move(to);
    if (event.target instanceof HTMLButtonElement) {
      const action = event.target.hasAttribute("data-remove") ? "[data-remove]" : "[data-play-now]";
      selected?.querySelector<HTMLButtonElement>(action)?.focus({ preventScroll: true });
    }
  }, { signal });

  list.addEventListener("pointerdown", event => {
    cancel();
    if (event.pointerType !== "mouse" || !event.isPrimary || event.button || (event.target as Element).closest("button")) return;
    const x = event.clientX - list.getBoundingClientRect().left;
    if (x < list.clientLeft || x >= list.clientLeft + list.clientWidth) return;
    drag = { id: event.pointerId, y: event.clientY, top: list.scrollTop, moved: false };
    list.setPointerCapture(event.pointerId);
  }, { signal });
  list.addEventListener("pointermove", event => {
    if (!drag || drag.id !== event.pointerId) return;
    const delta = drag.y - event.clientY;
    if (!drag.moved && Math.abs(delta) < 3) return;
    drag.moved = true;
    list.dataset.drag = "";
    list.scrollTop = drag.top + delta;
  }, { signal });
  const release = (event: PointerEvent) => {
    if (drag?.id !== event.pointerId) return;
    if (event.type === "pointerup" && !drag.moved) {
      const index = rowIndex(document.elementFromPoint(event.clientX, event.clientY));
      if (index >= 0) move(index);
    }
    drag = undefined;
    delete list.dataset.drag;
  };
  for (const type of ["pointerup", "pointercancel", "lostpointercapture"] as const) {
    list.addEventListener(type, release, { signal });
  }
  list.addEventListener("focusin", event => {
    const index = rowIndex(event.target);
    if (index < 0) return;
    // Tab can scroll a button into view just before focusin. Its pending
    // scroll event must not replace the row the user just focused.
    if (selected !== list.children.item(index)) cancel();
    lastTop = list.scrollTop;
    select(index);
  }, { signal });

  function draw() {
    const key = selected?.dataset.entry;
    const kept = key ? Array.from(list.children).findIndex(row => row.getAttribute("data-entry") === key) : -1;
    move(kept >= 0 ? kept : Math.round(cursor), false);
  }
  const observer = new ResizeObserver(() => move(cursor, false));
  observer.observe(list);
  const stop = watchForeground(active => { if (!active && frame) move(cursor, false); });
  signal.addEventListener("abort", () => { cancel(); observer.disconnect(); stop(); }, { once: true });
  return {draw, by};
}
