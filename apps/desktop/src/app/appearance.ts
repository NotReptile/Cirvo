// I.5: тема и внешний вид. Persist в localStorage, применение на
// bootstrap'е и при изменении в settings. Никаких импортов из ui.ts —
// модуль самодостаточный, чтобы его мог дёрнуть bootstrap до того,
// как ui-state инициализирован.

import { refreshWallpaper } from "./wallpaper";
import { configureMotion } from "./motion";

export type ThemeMode = "dark" | "light" | "auto" | "ocean" | "forest" | "plum" | "prism" | "aurora" | "blueprint" | "contour" | "eclipse" | "nightfall";
export function hasThemeBackdrop(theme: ThemeMode): boolean {
  return ["prism","aurora","blueprint","contour","eclipse","nightfall"].includes(theme);
}
export type Density = "cozy" | "compact";
export type GifAvatarsMode = "smart" | "always" | "hover" | "never";

export interface AppearanceSettings {
  theme: ThemeMode;
  accent: string; // hex #rrggbb или "" = дефолт темы
  density: Density;
  groupMessages: boolean; // склеивать подряд идущие от одного автора
  roleColors: boolean; // подсвечивать имя автора цветом роли
  gifAvatars: GifAvatarsMode;
  reduceMotion: boolean;
  panelOpacity: number;
  glassBlur: number;
  channelsCollapsed: boolean;
}

const LS_KEY = "cirvo:appearance";

const DEFAULTS: AppearanceSettings = {
  theme: "eclipse",
  panelOpacity: 68,
  glassBlur: 10,
  channelsCollapsed: false,
  accent: "",
  density: "cozy",
  groupMessages: true,
  roleColors: true,
  reduceMotion: false,
  gifAvatars: "smart"
};

let cache: AppearanceSettings | null = null;

function read(): AppearanceSettings {
  if (cache) return cache;
  try {
    const raw = localStorage.getItem(LS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<AppearanceSettings> & { motionVersion?: number };
      // Older clients saved "always" even when only the theme changed.
      if (!parsed.motionVersion && parsed.gifAvatars === "always") parsed.gifAvatars = "smart";
      cache = { ...DEFAULTS, ...parsed };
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
    localStorage.setItem(LS_KEY, JSON.stringify({ ...next, motionVersion: 1 }));
  } catch {
    /* quota */
  }
  applyAppearance();
}

export function getAppearance(): AppearanceSettings {
  return read();
}

export function updateAppearance(patch: Partial<AppearanceSettings>): AppearanceSettings {
  const next = { ...read(), ...patch };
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
  root.toggleAttribute("data-reduce-motion", s.reduceMotion);
  root.dataset.theme = resolveTheme(s.theme);
  root.toggleAttribute("data-layered-theme", hasThemeBackdrop(s.theme));
  root.style.setProperty("--panel-opacity", String(Math.max(0.25, Math.min(1, s.panelOpacity / 100))));
  root.style.setProperty("--panel-blur", Math.max(0, Math.min(24, s.glassBlur)) + "px");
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
