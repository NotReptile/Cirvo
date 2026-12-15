/** Переносимый набор оформления. Сюда не входят файлы, адреса серверов и режим движения. */
export const scenes = [
  "horizon", "singularity", "depth", "sakura", "storm", "cyberpunk",
  "obsidian", "emerald", "cassette", "moonlight",
] as const;
export type Scene = (typeof scenes)[number];
export const graphicThemes = ["prism", "aurora", "blueprint", "contour", "eclipse", "nightfall"] as const;
export const basicThemes = ["dark", "light", "auto", "ocean", "forest", "plum"] as const;
export const themes = [...scenes, ...graphicThemes, ...basicThemes];
export type ThemeMode = (typeof themes)[number];
export type Density = "cozy" | "compact";
// Presets are starting values. The user can then adjust any of the three sliders.
export const chatSizes = {
  cozy: { messageSize: 14, avatarSize: 40, messageGap: 14 },
  compact: { messageSize: 13, avatarSize: 32, messageGap: 6 },
} as const;
export const rangeOptions = {
  panelOpacity: [25, 100, 54],
  navOpacity: [25, 100, 54],
  chatOpacity: [25, 100, 54],
  glassBlur: [0, 24, 0],
  menuOpacity: [35, 100, 65],
  wallpaperStrength: [10, 100, 100],
  wallpaperX: [0, 100, 50],
  wallpaperY: [0, 100, 50],
  wallpaperZoom: [100, 180, 100],
  wallpaperSaturation: [0, 150, 100],
  wallpaperBlur: [0, 20, 0],
  cornerRadius: [4, 22, 14],
  borderWidth: [0, 3, 1],
  messageSize: [12, 21, chatSizes.cozy.messageSize],
  avatarSize: [24, 56, chatSizes.cozy.avatarSize],
  messageGap: [3, 26, chatSizes.cozy.messageGap],
} as const;
export const colorOptions = ["accent", "secondary", "tint", "stroke"] as const;
export type RangeKey = keyof typeof rangeOptions;
export type ColorKey = typeof colorOptions[number];
export type Style = Record<RangeKey, number> & Record<ColorKey, string> & {
  theme: ThemeMode;
  density: Density;
};

const own = (o: object, key: PropertyKey) => Object.prototype.hasOwnProperty.call(o, key);

export function isColor(value: unknown): value is string {
  return typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value);
}

// Always copy a fixed set of fields. Never assign arbitrary JSON to the DOM or settings.
export function readStyle(source?: unknown): Style {
  const values = source && typeof source === "object" ? source as Record<string, unknown> : {};
  const out = {} as Style;
  out.theme = themes.includes(values.theme as ThemeMode) ? values.theme as ThemeMode : "horizon";
  out.density = values.density === "compact" ? "compact" : "cozy";
  for (const key of colorOptions) out[key] = isColor(values[key]) ? values[key] : "";
  for (const key of Object.keys(rangeOptions) as RangeKey[]) {
    const [min, max, standard] = rangeOptions[key];
    const fallback = key === "messageSize" || key === "avatarSize" || key === "messageGap"
      ? chatSizes[out.density][key] : standard;
    const value = values[key];
    out[key] = typeof value === "number" && Number.isFinite(value)
      ? Math.min(max, Math.max(min, Math.round(value))) : fallback;
  }
  // Keep the existing opacity when upgrading a theme with a single slider.
  for (const key of ["navOpacity", "chatOpacity"] as const) {
    if (!Number.isFinite(values[key])) out[key] = out.panelOpacity;
  }
  return out;
}

export function importStyle(raw: string): Style | undefined {
  if (raw.length > 10_000) return;
  try {
    const {version, style} = JSON.parse(raw);
    if (version !== 1 || !style || !themes.includes(style.theme)) return;
    if (style.density !== "compact" && style.density !== "cozy") return;
    // Older v1 exports included the viewer's tile setting. Public cards are
    // now chosen by their owner and are never imported with a local theme.
    if (own(style, "voiceTile") && ["glass", "profile", "banner"].includes(style.voiceTile))
      delete style.voiceTile;
    const validated = readStyle(style);
    if (!Object.keys(style).every(key => own(validated, key) && validated[key as keyof Style] === style[key])) return;
    return validated;
  } catch { return; }
}

export function exportStyle(style: Style): string {
  return JSON.stringify({ version: 1, style: readStyle(style) }, null, 2);
}

export function onAccent(hex: string): string {
  if (!isColor(hex)) return "#fff";
  const [r, g, b] = [1,3,5].map(i => {
    const value = parseInt(hex.slice(i,i+2),16) / 255;
    return value <= .04045 ? value / 12.92 : ((value+.055) / 1.055) ** 2.4;
  });
  return .2126 * r + .7152 * g + .0722 * b > .18 ? "#0a0c11" : "#fff";
}

// The wallpaper switch and pins stay on this device. No path, file or server
// address is part of the portable style.
export interface SavedLook { name: string; style: Style; useThemeWallpaper?: boolean; favorite?: boolean }
export type LocalLook = Style & { useThemeWallpaper: boolean };
export function localLook(source: Style & {useThemeWallpaper?: boolean}): LocalLook {
  return { ...readStyle(source), useThemeWallpaper: source.useThemeWallpaper === true };
}

// Scope by the API origin. Never store credentials, query strings or fragments.
export function serverLookKey(url: string): string | undefined {
  try {
    const origin = new URL(url).origin;
    if (origin && origin !== "null") return "cirvo:server-look:v1:" + origin;
  } catch { /* No server selected yet. */ }
}
const storageKey = "cirvo:looks:v1";
export const maxLooks = 20;
export function savedLooks(): SavedLook[] {
  try {
    const data: unknown = JSON.parse(localStorage.getItem(storageKey) ?? "[]");
    if (Array.isArray(data)) return data.slice(0, maxLooks)
      .filter(item => typeof item?.name === "string" && item.name.length <= 32 && item.name.trim() && item.style)
      .map(item => ({ name: item.name, style: readStyle(item.style),
        ...(typeof item.useThemeWallpaper === "boolean" ? {useThemeWallpaper:item.useThemeWallpaper} : {}),
        ...(item.favorite === true ? {favorite:true} : {}) }));
  } catch { /* Corrupt or unavailable local storage. */ }
  return [];
}

export function saveLooks(items: SavedLook[]): boolean {
  if (items.length > maxLooks) return false;
  try {
    localStorage.setItem(storageKey, JSON.stringify(items));
    return true;
  } catch { return false; }
}
