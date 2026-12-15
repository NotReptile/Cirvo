import { escapeHtml } from "../util/html";
import { icon } from "../icons";
import { watchForeground } from "../motion";

export function coverImage(key = "", fallback = ""): string {
  const valid = /^(library:[a-f0-9]{64}|video:(youtube:[A-Za-z0-9_-]{11}|rutube:[a-f0-9]{32}))$/.test(key);
  // Stable cover colours let adjacent tracks remain distinguishable offline.
  const tone = Array.from(fallback).reduce((hash, char) => (Math.imul(hash, 31) + char.charCodeAt(0)) >>> 0, 0) % 5;
  return `<span class="music-cover" data-tone="${tone}" aria-hidden="true">${icon("music", { size: 15 })}${valid ? `<img data-cover="${escapeHtml(key)}" alt="" draggable="false" decoding="async">` : ""}</span>`;
}

export function bindMusicCovers(dialog: HTMLElement, load: (key: string) => Promise<Blob>, signal: AbortSignal) {
  const cache = new Map<string, string>();
  const pending = new Set<string>();
  const failed = new Map<string, number>();
  const visible = new Set<HTMLImageElement>();
  let images = new Set<HTMLImageElement>();
  let wanted = new Set<string>();
  let active = false;

  function pump() {
    if (!active || signal.aborted) return;
    for (const img of visible) {
      const key = img.dataset.cover!;
      const existing = cache.get(key);
      if (existing) {
        if (img.getAttribute("src") !== existing) img.src = existing;
        continue;
      }
      if (pending.size >= 3 || pending.has(key) || (failed.get(key) || 0) > Date.now()) continue;
      pending.add(key);
      void load(key.replace(/^library:/, "")).then(blob => {
        if (signal.aborted || !wanted.has(key)) return;
        if (blob.type !== "image/webp") throw new Error("invalid cover");
        cache.set(key, URL.createObjectURL(blob));
      }).catch(() => {
        if (!signal.aborted && wanted.has(key)) failed.set(key, Date.now() + 60_000);
      }).finally(() => { pending.delete(key); pump(); });
    }
  }

  const observer = new IntersectionObserver(entries => {
    for (const entry of entries) {
      const image = entry.target as HTMLImageElement;
      if (images.has(image) && entry.isIntersecting) visible.add(image);
      else visible.delete(image);
    }
    pump();
  });
  const unwatch = watchForeground(foreground => {
    active = foreground;
    if (foreground) pump();
  });
  signal.addEventListener("abort", () => {
    unwatch();
    observer.disconnect();
    for (const url of cache.values()) URL.revokeObjectURL(url);
    cache.clear();
    images.clear();
    visible.clear();
  }, { once: true });

  return function update() {
    if (signal.aborted) return;
    const next = new Set(dialog.querySelectorAll<HTMLImageElement>("img[data-cover]"));
    for (const old of images) if (!next.has(old)) {
      observer.unobserve(old);
      visible.delete(old);
    }
    for (const image of next) if (!images.has(image)) observer.observe(image);
    images = next;
    wanted = new Set(Array.from(images, img => img.dataset.cover!));
    for (const [key, url] of cache) if (!wanted.has(key)) { URL.revokeObjectURL(url); cache.delete(key); }
    for (const key of failed.keys()) if (!wanted.has(key)) failed.delete(key);
    pump();
  };
}
