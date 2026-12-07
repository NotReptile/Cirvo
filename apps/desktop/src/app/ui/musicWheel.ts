// Native scroll gives wheel, touch and keyboard the same position. Mouse drag
// updates that position continuously, including between two track centres.
export function attachMusicWheel(list: HTMLOListElement, counter: HTMLElement, signal: AbortSignal) {
  let selection = 0;
  const last = () => Math.max(0, list.children.length - 1);
  const extent = () => Math.max(0, list.scrollHeight - list.clientHeight);
  const position = () => extent() ? Math.min(last(), list.scrollTop / extent() * last()) : Math.min(selection, last());
  let drag: { id: number; y: number; top: number; last: number; time: number; speed: number; moved: boolean } | undefined;
  let frame = 0;
  let blockClick = false;
  const reduced = () => matchMedia("(prefers-reduced-motion: reduce)").matches || document.documentElement.hasAttribute("data-reduce-motion");
  function draw() {
    frame = 0;
    const cards = Array.from(list.children) as HTMLElement[];
    const fits = extent() === 0;
    const pos = position();
    const selected = Math.round(pos);
    selection = selected;
    counter.textContent = cards.length ? (selected + 1) + " / " + cards.length : "";
    cards.forEach((card, i) => {
      const d = Math.max(-5, Math.min(5, i - pos)), a = Math.abs(d);
      const plaque = card.firstElementChild as HTMLElement;
      plaque.style.transform = fits ? "translateX(4px)" : "translateX(" + (4 + 86 * (1 - Math.cos(d * .24))) + "px) rotate(" + (d * 4) + "deg) scale(" + (1 - a * .045) + ")";
      card.style.zIndex = String(100 - Math.round(a * 12));
      card.style.opacity = String(fits ? 1 : Math.max(.2, 1 - a * .14));
      card.toggleAttribute("data-center", i === selected);
      for (const action of card.querySelectorAll<HTMLButtonElement>("button")) action.hidden = i !== selected;
    });
  }
  function move(index: number) {
    selection = Math.max(0, Math.min(last(), index));
    if (!extent() || !last()) { draw(); return; }
    list.scrollTo({top: selection / last() * extent(), behavior: reduced() ? "instant" : "smooth"});
  }
  list.addEventListener("scroll", () => { if (!frame) frame = requestAnimationFrame(draw); }, {signal});
  list.addEventListener("pointerdown", e => {
    if (e.pointerType !== "mouse" || e.button !== 0 || !e.isPrimary || (e.target as Element).closest("button")) return;
    drag = {id:e.pointerId, y:e.clientY, top:list.scrollTop, last:e.clientY, time:e.timeStamp, speed:0, moved:false};
    list.dataset.drag = "";
    list.scrollTo({top:list.scrollTop, behavior:"instant"});
    list.setPointerCapture(e.pointerId);
  }, {signal});
  list.addEventListener("pointermove", e => {
    if (!drag || drag.id !== e.pointerId) return;
    const delta = drag.y - e.clientY;
    if (!drag.moved && Math.abs(delta) < 3) return;
    drag.moved = true;
    drag.speed = .35 * drag.speed + .65 * (drag.last - e.clientY) / Math.max(1, e.timeStamp - drag.time);
    drag.time = e.timeStamp; drag.last = e.clientY;
    list.scrollTop = drag.top + delta;
  }, {signal});
  const finish = (e: PointerEvent) => {
    if (!drag || drag.id !== e.pointerId) return;
    const {moved, speed, time} = drag;
    drag = undefined;
    const landed = position();
    const coast = e.type === "pointerup" && e.timeStamp - time < 70 ? Math.max(-2, Math.min(2, 2 * speed)) : 0;
    delete list.dataset.drag;
    if (list.hasPointerCapture(e.pointerId)) list.releasePointerCapture(e.pointerId);
    if (moved) {
      blockClick = true; setTimeout(() => { blockClick = false; }, 0);
      move(Math.round(landed + coast));
    } else if (e.type === "pointerup") {
      const row = document.elementFromPoint(e.clientX, e.clientY)?.closest("li");
      if (row?.parentElement === list) move(Array.prototype.indexOf.call(list.children, row));
    }
  };
  for (const event of ["pointerup", "pointercancel", "lostpointercapture"] as const) list.addEventListener(event, finish, {signal});
  list.addEventListener("click", e => { if (blockClick) { e.stopPropagation(); return; }
    const target = e.target as Element;
    const row = target.closest("li");
    if (row?.parentElement === list && !target.closest("button")) move(Array.prototype.indexOf.call(list.children, row)); }, {capture:true, signal});
  list.addEventListener("keydown", e => {
    const pos = Math.round(position());
    const to = {ArrowUp:pos-1, ArrowDown:pos+1, Home:0, End:list.children.length-1}[e.key];
    if (to !== undefined) { e.preventDefault(); move(to); }
  }, {signal});
  list.addEventListener("wheel", e => {
    if (extent() || !e.deltaY || !last()) return;
    const target = Math.max(0, Math.min(last(), selection + Math.sign(e.deltaY)));
    if (target !== selection) { e.preventDefault(); move(target); }
  }, {signal, passive:false});
  const observer = new ResizeObserver(draw);
  observer.observe(list);
  signal.addEventListener("abort", () => { observer.disconnect(); cancelAnimationFrame(frame); }, {once:true});
  return {draw, by: (direction: number) => move(Math.round(position()) + direction)};
}
