import { escapeHtml } from "../util/html";

export function coverImage(key = ""): string {
  const valid = /^(library:[a-f0-9]{64}|video:(youtube:[A-Za-z0-9_-]{11}|rutube:[a-f0-9]{32}))$/.test(key);
  return `<span class="music-cover" aria-hidden="true">${valid ? `<img data-cover="${escapeHtml(key)}" alt="" draggable="false">` : ""}</span>`;
}

export function bindMusicCovers(dialog: HTMLElement, load: (key: string) => Promise<Blob>, signal: AbortSignal) {
  const cache = new Map<string,string>();
  const pending = new Set<string>();
  const failed = new Map<string,number>();
  let scheduled = false;
  function update() {
    if (signal.aborted) return;
    const images = dialog.querySelectorAll<HTMLImageElement>("img[data-cover]");
    const wanted = new Set(Array.from(images, img => img.dataset.cover!));
    for (const [key,url] of cache) if (!wanted.has(key)) { URL.revokeObjectURL(url); cache.delete(key); }
    for (const key of failed.keys()) if (!wanted.has(key)) failed.delete(key);
    for (const img of images) {
      const key = img.dataset.cover!;
      const existing = cache.get(key);
      if (existing) { if (img.getAttribute("src") !== existing) img.src = existing; continue; }
      if (pending.size >= 3 || pending.has(key) || (failed.get(key) || 0) > Date.now()) continue;
      pending.add(key);
      void load(key.replace(/^library:/,"")).then(blob => {
        if (signal.aborted) return;
        if (blob.type !== "image/webp") throw new Error("invalid cover");
        cache.set(key,URL.createObjectURL(blob));
      }).catch(() => { if (!signal.aborted) failed.set(key,Date.now()+60_000); }).finally(() => {
        pending.delete(key);
        if (!scheduled && !signal.aborted) {scheduled=true;queueMicrotask(()=>{scheduled=false;update();});}
      });
    }
  }
  signal.addEventListener("abort", () => { for (const url of cache.values()) URL.revokeObjectURL(url); cache.clear(); }, {once:true});
  return update;
}
