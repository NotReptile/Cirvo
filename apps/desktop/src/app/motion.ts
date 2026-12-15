import type { GifAvatarsMode } from "./appearance";

export type MotionKind = "profile" | "server" | "content";
type Motion = {
  kind: MotionKind;
  visible: boolean;
  paint?: (playing: boolean) => void;
  hover?: HTMLElement;
  cleanup?: () => void;
};
const tracked = new Map<HTMLElement, Motion>();
const decoration = '.avatar-pic[class*="avatar-deco-"], .profile-effect, .music-banner[data-music-channel]';
let viewport: IntersectionObserver;
let system: MediaQueryList;
let focused = false;
let foreground = false;
const listeners = new Set<(active: boolean) => void>();
let paused = true;
let reduced = false;
let mode: GifAvatarsMode = "smart";

export function watchForeground(listener: (active: boolean) => void): () => void {
  listeners.add(listener);
  listener(foreground);
  return () => listeners.delete(listener);
}

// Only decorative surfaces and inline images participate. Never touch call tracks or PiP.
function shouldPlay(el: HTMLElement, motion: Motion): boolean {
  if (paused || !motion.visible) return false;
  if (motion.kind === "content") return true;
  if (mode === "never") return false;
  // Keep the speaker's artwork in the filmstrip without animating a full
  // resolution GIF alongside a real-time screen share.
  if (el.classList.contains("voice-card-banner") && el.closest("[data-still-card]")) return false;
  const hover = motion.hover?.matches(":hover") ?? false;
  if (motion.kind === "server") return hover;
  if (mode === "always" || hover) return true;
  return mode === "smart" && !!el.closest(
    ".user-profile-avatar, .user-profile-banner, .profile-call-preview, .voice-tile.speaking, .voice-inline-participant.speaking, .call-bar-info.speaking",
  );
}

function sync(el: HTMLElement, motion: Motion): void {
  const play = shouldPlay(el, motion);
  if (el.matches(decoration)) el.toggleAttribute("data-motion-playing", play);
  motion.paint?.(play);
}

export function configureMotion(next: GifAvatarsMode, reduce: boolean, updateWallpaper: () => void): void {
  if (system && mode === next && reduced === reduce) {
    updateWallpaper();
    return;
  }
  mode = next;
  reduced = reduce;
  const update = () => {
    const active = focused && !document.hidden;
    if (foreground !== active) {
      foreground = active;
      listeners.forEach(listener => listener(active));
    }
    paused = !active || reduced || system.matches;
    document.documentElement.toggleAttribute("data-page-hidden", document.hidden);
    document.documentElement.toggleAttribute("data-motion-paused", paused);
    updateWallpaper();
    tracked.forEach((motion, el) => { if (motion.visible) sync(el, motion); });
  };
  if (!system) {
    system = window.matchMedia("(prefers-reduced-motion: reduce)");
    focused = document.hasFocus();
    window.addEventListener("blur", () => { focused = false; update(); });
    window.addEventListener("focus", () => { focused = true; update(); });
    document.addEventListener("visibilitychange", () => { focused = document.hasFocus(); update(); });
    system.addEventListener("change", update);
  }
  update();
}

export function forgetMotion(el: HTMLElement): void {
  tracked.get(el)?.cleanup?.();
  if (!tracked.delete(el)) return;
  viewport.unobserve(el);
  el.removeAttribute("data-motion-playing");
}

export function watchMotion(el: HTMLElement, kind: MotionKind, paint?: Motion["paint"]): void {
  if (!viewport) {
    viewport = new IntersectionObserver(entries => {
      for (const entry of entries) {
        const node = entry.target as HTMLElement;
        const motion = tracked.get(node);
        if (!motion) continue;
        motion.visible = entry.isIntersecting && entry.intersectionRatio > 0;
        sync(node, motion);
      }
    }, { threshold: [0, 0.0001] });
    new MutationObserver(changes => {
      if (!tracked.size || !changes.some(change => Array.from(change.removedNodes).some(node => node.nodeType === 1))) return;
      for (const node of tracked.keys()) if (!node.isConnected) forgetMotion(node);
    }).observe(document, { childList: true, subtree: true });
  }
  const existing = tracked.get(el);
  const motion: Motion = existing ?? { kind, visible: false };
  if (!existing) {
    tracked.set(el, motion);
    viewport.observe(el);
    if (kind !== "content") {
      const target = el.closest<HTMLElement>(".style-choice, .user-profile-banner, .avatar-pic, .ws-rail-icon, .voice-tile, .call-card, .call-bar-info, .profile-call-preview") ?? el;
      const refresh = () => sync(el, motion);
      motion.hover = target;
      target.addEventListener("mouseenter", refresh);
      target.addEventListener("mouseleave", refresh);
      motion.cleanup = () => {
        target.removeEventListener("mouseenter", refresh);
        target.removeEventListener("mouseleave", refresh);
      };
    }
  }
  motion.paint = paint;
  sync(el, motion);
}

export function refreshProfileMotion(root: ParentNode): void {
  root.querySelectorAll<HTMLElement>(decoration + ", .avatar-img, .voice-card-banner").forEach(el => {
    const motion = tracked.get(el);
    if (motion) sync(el, motion);
    else if (el.matches(decoration)) watchMotion(el, "profile");
  });
}
