import { t } from "./i18n";
import { isAnimated } from "./mediaCache";
let database: Promise<IDBDatabase> | undefined;
let currentUrl = "";
let file: Blob | null = null;
let animatedImage = false;
let revision = 0;
let pauseForShare = false;
let lastState = "";
const previewFrames = new WeakMap<HTMLCanvasElement, Element>();

// Reuse a decoded frame so the settings preview never starts a second video player.
export function syncWallpaperPreview(): void {
  const canvas = document.querySelector<HTMLCanvasElement>("#wallpaper-preview-frame");
  if (!canvas) return;
  const media = document.querySelector("#cirvo-wallpaper")?.firstElementChild;
  if (media && media === previewFrames.get(canvas)) { canvas.hidden = false; return; }
  canvas.hidden = true;
  if (!(media instanceof HTMLImageElement || media instanceof HTMLVideoElement || media instanceof HTMLCanvasElement)) return;
  const [width, height] = media instanceof HTMLVideoElement ? [media.videoWidth, media.videoHeight]
    : media instanceof HTMLImageElement ? [media.naturalWidth, media.naturalHeight] : [media.width, media.height];
  if (!width || !height || (media instanceof HTMLVideoElement && media.readyState < 2)) return;
  const scale = Math.min(1, 960 / width, 540 / height);
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  const context = canvas.getContext("2d");
  if (context) {
    context.drawImage(media, 0, 0, canvas.width, canvas.height);
    previewFrames.set(canvas, media);
    canvas.hidden = false;
  }
}

function openDatabase(): Promise<IDBDatabase> {
  database ??= new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open("cirvo-appearance", 1);
    req.onupgradeneeded = () => req.result.createObjectStore("media");
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  }).catch((error) => { database = undefined; throw error; });
  return database;
}

export function refreshWallpaper(sharing = pauseForShare): void {
  pauseForShare = sharing;
  const root = document.documentElement;
  root.toggleAttribute("data-capture-active", sharing);
  const host = document.querySelector<HTMLElement>("#cirvo-wallpaper");
  if (!host) return;
  const show = root.hasAttribute("data-layered-theme");
  const paused = document.hidden || !show || sharing || root.hasAttribute("data-motion-paused");
  root.toggleAttribute("data-wallpaper-paused", paused);
  root.toggleAttribute("data-custom-wallpaper", !!file);
  const state = [revision, show, paused].join("-");
  if (state === lastState) return;
  lastState = state;
  queueMicrotask(syncWallpaperPreview);
  if (!file || !show) { host.replaceChildren(); return; }
  if (file.type.startsWith("video/")) {
    let v = host.querySelector("video");
    if (!v || v.src !== currentUrl) {
      v = document.createElement("video"); v.muted = true; v.loop = true; v.playsInline = true; v.src = currentUrl;
      v.preload = "auto"; host.replaceChildren(v);
    }
    if (paused) v.pause(); else void v.play().catch(() => {});
    return;
  }
  if (host.querySelector("img") && !animatedImage) return;
  if (paused && animatedImage) {
    const image = host.querySelector("img");
    if (image?.complete && image.naturalWidth) {
      const still = document.createElement("canvas");
      const scale = Math.min(1, 1920 / image.naturalWidth, 1080 / image.naturalHeight);
      still.width = Math.max(1, Math.round(image.naturalWidth * scale));
      still.height = Math.max(1, Math.round(image.naturalHeight * scale));
      still.getContext("2d")?.drawImage(image, 0, 0, still.width, still.height);
      host.replaceChildren(still);
      return;
    }
    if (host.querySelector("canvas")) return;
  }
  const img = document.createElement("img"); img.alt = ""; img.src = currentUrl;
  if (paused && animatedImage) img.onload = () => { if (host.contains(img)) { lastState = ""; refreshWallpaper(); } };
  host.replaceChildren(img);
}

export function wallpaperName(): string {
  return file instanceof File ? file.name : "";
}

async function showFile(next: Blob | null): Promise<void> {
  const version = ++revision;
  const animated = next && (next.type === "image/avif" || await isAnimated(next).catch(() => true));
  if (version !== revision) return;
  animatedImage = !!animated;
  if (currentUrl) URL.revokeObjectURL(currentUrl);
  file = next; currentUrl = next ? URL.createObjectURL(next) : "";
  document.querySelector("#cirvo-wallpaper")?.replaceChildren();
  lastState = "";
  refreshWallpaper();
}

export async function setWallpaper(next: File | null): Promise<void> {
  if (next && (!/^(image\/(png|jpeg|webp|gif|avif)|video\/(mp4|webm))$/.test(next.type) || next.size > 128 * 1024 * 1024)) {
    throw new Error(t("wallpaper.invalid"));
  }
  const db = await openDatabase();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction("media", "readwrite"), store = tx.objectStore("media");
    if (next) store.put(next, "background"); else store.delete("background");
    tx.oncomplete = () => resolve(); tx.onabort = tx.onerror = () => reject(tx.error);
  });
  await showFile(next);
}

export async function installWallpaper(): Promise<void> {
  const host = document.createElement("div");
  host.className = "wallpaper-backdrop";
  host.addEventListener("load", syncWallpaperPreview, true);
  host.addEventListener("loadeddata", syncWallpaperPreview, true);
  host.id = "cirvo-wallpaper"; host.setAttribute("aria-hidden", "true"); document.body.prepend(host);
  const version = revision;
  try {
    const db = await openDatabase();
    const req = db.transaction("media").objectStore("media").get("background");
    req.onsuccess = () => { if (version === revision && req.result instanceof Blob) showFile(req.result); };
  } catch { /* Хранилище недоступно — оставляем встроенный фон. */ }
}
