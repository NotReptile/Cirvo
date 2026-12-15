// I.5: тема и внешний вид. Persist в localStorage, применение на
// bootstrap'е и при изменении в settings. Никаких импортов из ui.ts —
// модуль самодостаточный, чтобы его мог дёрнуть bootstrap до того,
// как ui-state инициализирован.

import { refreshWallpaper } from "./wallpaper";
import { configureMotion } from "./motion";
import { basicThemes, localLook, onAccent, readStyle, scenes, serverLookKey, themes, type LocalLook, type Style, type ThemeMode } from "./styleOptions";
export type { Density, ThemeMode } from "./styleOptions";

export function hasThemeBackdrop(theme: ThemeMode): boolean {
  return !basicThemes.some(id => id === theme);
}
export type GifAvatarsMode = "smart" | "always" | "hover" | "never";

export interface AppearanceSettings extends Style {
  groupMessages: boolean; // склеивать подряд идущие от одного автора
  roleColors: boolean; // подсвечивать имя автора цветом роли
  gifAvatars: GifAvatarsMode;
  reduceMotion: boolean;
  channelsCollapsed: boolean;
  useThemeWallpaper: boolean;
}

const LS_KEY = "cirvo:appearance";

const DEFAULTS: AppearanceSettings = {
  ...readStyle(),
  channelsCollapsed: false,
  useThemeWallpaper: false,
  groupMessages: true,
  roleColors: true,
  reduceMotion: false,
  gifAvatars: "smart"
};

let cache: AppearanceSettings | null = null;
let serverKey: string | undefined;
let commonLook: LocalLook | null = null;
let persisted = true;

export function isServerLook(): boolean { return commonLook !== null; }
export function canUseServerLook(): boolean { return !!serverKey; }
export function appearanceSaved(): boolean { return persisted; }

export function selectServerLook(url: string): void {
  if (commonLook) cache = { ...read(), ...commonLook };
  commonLook = null;
  serverKey = serverLookKey(url);
  if (!serverKey) return;
  try {
    const stored = JSON.parse(localStorage.getItem(serverKey) ?? "null");
    if (!stored || !themes.includes(stored.theme)) return;
    commonLook = localLook(read());
    cache = { ...read(), ...localLook(stored) };
  } catch { /* Keep the common appearance on a corrupt or unavailable entry. */ }
}

export function setServerLook(enabled: boolean): boolean {
  if (!serverKey || enabled === isServerLook()) return false;
  try {
    if (enabled) {
      const current = localLook(read());
      localStorage.setItem(serverKey, JSON.stringify(current));
      commonLook = current;
    } else {
      localStorage.removeItem(serverKey);
      cache = { ...read(), ...commonLook };
      commonLook = null;
      applyAppearance();
    }
    return true;
  } catch { return false; }
}

function read(): AppearanceSettings {
  if (cache) return cache;
  try {
    const raw = localStorage.getItem(LS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<AppearanceSettings> & { motionVersion?: number };
      // Older clients saved "always" even when only the theme changed.
      if (!parsed.motionVersion && parsed.gifAvatars === "always") parsed.gifAvatars = "smart";
      cache = { ...DEFAULTS, ...readStyle(parsed) };
      for (const key of ["groupMessages", "roleColors", "reduceMotion", "channelsCollapsed", "useThemeWallpaper"] as const) {
        if (typeof parsed[key] === "boolean") cache[key] = parsed[key];
      }
      if (parsed.gifAvatars && ["always","never","smart","hover"].includes(parsed.gifAvatars)) {
        cache.gifAvatars = parsed.gifAvatars;
      }
      return cache;
    }
  } catch {
    /* corrupt JSON */
  }
  cache = { ...DEFAULTS };
  return cache;
}

function write(next: AppearanceSettings): void {
  cache = next;
  try {
    // Motion, accessibility and navigation preferences are shared even when
    // this server has its own colours, wallpaper mode and layout.
    if (serverKey && commonLook) localStorage.setItem(serverKey, JSON.stringify(localLook(next)));
    localStorage.setItem(LS_KEY, JSON.stringify({ ...next, ...commonLook, motionVersion: 1 }));
    persisted = true;
  } catch {
    persisted = false;
  }
  applyAppearance();
}

export function getAppearance(): AppearanceSettings {
  return read();
}

export function updateAppearance(patch: Partial<AppearanceSettings>): AppearanceSettings {
  const next = { ...read(), ...patch };
  if (patch.panelOpacity !== undefined) {
    next.navOpacity = patch.navOpacity ?? patch.panelOpacity;
    next.chatOpacity = patch.chatOpacity ?? patch.panelOpacity;
  }
  Object.assign(next, readStyle(next));
  write(next);
  return next;
}

// resolveTheme — для "auto" смотрит prefers-color-scheme. Вызывается
// каждый раз при applyAppearance, чтобы при смене системной темы UI
// подхватывал (плюс есть listener'а на matchMedia ниже).
function resolveTheme(mode: ThemeMode): Exclude<ThemeMode, "auto"> {
  if (mode === "auto") {
    const mq = typeof window !== "undefined" && window.matchMedia
      ? window.matchMedia("(prefers-color-scheme: light)")
      : null;
    return mq && mq.matches ? "light" : "dark";
  }
  return mode;
}

export function applyAppearance(): void {
  if (typeof document === "undefined") return;
  const s = read();
  const root = document.documentElement;
  const css = (name: string, value: string) => {
    if (root.style.getPropertyValue(name) === value) return;
    if (value) root.style.setProperty(name, value);
    else root.style.removeProperty(name);
  };
  root.toggleAttribute("data-reduce-motion", s.reduceMotion);
  const theme = resolveTheme(s.theme);
  if (root.dataset.theme !== theme) root.dataset.theme = theme;
  const light = theme === "light" || theme === "sakura";
  root.toggleAttribute("data-light-palette", light);
  root.toggleAttribute("data-scene", scenes.some(id => id === theme));
  root.toggleAttribute("data-use-theme-wallpaper", s.useThemeWallpaper);
  root.toggleAttribute("data-native-backdrop", hasThemeBackdrop(s.theme));
  root.toggleAttribute("data-layered-theme", hasThemeBackdrop(s.theme) || root.hasAttribute("data-custom-wallpaper"));
  css("--panel-opacity", String(s.panelOpacity / 100));
  css("--nav-opacity", String(s.navOpacity / 100));
  css("--chat-opacity", String(s.chatOpacity / 100));
  root.toggleAttribute("data-nav-opacity", s.navOpacity !== s.panelOpacity);
  root.toggleAttribute("data-chat-opacity", s.chatOpacity !== s.panelOpacity);
  css("--panel-border", s.borderWidth + "px");
  css("--panel-blur", s.glassBlur + "px");
  css("--menu-opacity", s.menuOpacity + "%");
  css("--wallpaper-strength", String(s.wallpaperStrength / 100));
  css("--wallpaper-x", s.wallpaperX + "%");
  css("--wallpaper-y", s.wallpaperY + "%");
  css("--wallpaper-zoom", String(s.wallpaperZoom / 100));
  css("--wallpaper-filter", [
    s.wallpaperSaturation === 100 ? "" : `saturate(${s.wallpaperSaturation}%)`,
    s.wallpaperBlur ? `blur(${s.wallpaperBlur}px)` : "",
  ].filter(Boolean).join(" "));
  css("--ui-radius", s.cornerRadius + "px");
  root.toggleAttribute("data-radius", s.cornerRadius !== DEFAULTS.cornerRadius);
  css("--message-size", s.messageSize + "px");
  css("--chat-avatar", s.avatarSize + "px");
  root.toggleAttribute("data-avatar-size", s.avatarSize !== 40 || s.density === "compact");
  css("--message-gap", s.messageGap + "px");
  css("--on-accent", s.accent ? onAccent(s.accent) : "");
  css("--send-ink", s.accent ? onAccent(s.accent) : light ? "#fff" : "");
  const tint = s.tint ? `color-mix(in srgb,${s.tint} 35%,var(--bg))` : "";
  css("--prism-pane", tint ? `color-mix(in srgb,${tint} calc(var(--panel-opacity) * 100%),transparent)` : "");
  css("--border", s.stroke ? `color-mix(in srgb,${s.stroke} 47%,transparent)` : "");
  css("--ui-outline", s.stroke ? "var(--border)" : "");
  const ink = (hex: string) => `color-mix(in srgb,${hex} 58%,${light ? "#111627" : "#ffffff"})`;
  css("--user-ink", s.accent ? ink(s.accent) : "");
  css("--secondary-accent", s.secondary ? ink(s.secondary) : "");
  root.toggleAttribute("data-channels-collapsed", s.channelsCollapsed);
  configureMotion(s.gifAvatars, s.reduceMotion, refreshWallpaper);
  if (s.density === "compact") root.dataset.density = "compact";
  else delete root.dataset.density;
  if (s.accent) {
    root.style.setProperty("--accent", s.accent);
    root.style.setProperty("--user-accent", s.accent);
    // Hover: чуть темнее основного. color-mix даёт ровный результат без
    // ручного rgb-arithmetic.
    root.style.setProperty("--accent-hover", `color-mix(in srgb, ${s.accent} 80%, black)`);
  } else {
    root.style.removeProperty("--accent");
    root.style.removeProperty("--user-accent");
    root.style.removeProperty("--accent-hover");
  }
  if (!s.groupMessages) root.dataset.groupMessages = "off";
  else delete root.dataset.groupMessages;
  if (!s.roleColors) root.dataset.roleColors = "off";
  else delete root.dataset.roleColors;
}

let _autoListenerInstalled = false;
export function watchSystemTheme(): void {
  if (_autoListenerInstalled) return;
  if (typeof window === "undefined" || !window.matchMedia) return;
  _autoListenerInstalled = true;
  const mq = window.matchMedia("(prefers-color-scheme: light)");
  const onChange = () => {
    // Применяем только если юзер в "auto" режиме — иначе явный выбор
    // юзера не должен «перетираться» системой.
    if (read().theme === "auto") applyAppearance();
  };
  if (typeof mq.addEventListener === "function") mq.addEventListener("change", onChange);
  else if (typeof mq.addListener === "function") mq.addListener(onChange);
}
