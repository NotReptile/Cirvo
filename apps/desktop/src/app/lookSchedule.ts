import { appearanceSaved, isServerLook, updateAppearance } from "./appearance";
import { savedLooks, type SavedLook } from "./styleOptions";

export interface LookSchedule {
  enabled: boolean;
  day: string;
  night: string;
  dayTime: string;
  nightTime: string;
  applied?: number;
}

const key = "cirvo:look-schedule:v1";
const timePattern = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
let timeout: ReturnType<typeof setTimeout> | undefined;
let notify: (() => void) | undefined;

export function readSchedule(items: SavedLook[]): LookSchedule {
  const fallback = {
    enabled: false, day: items[0]?.name ?? "", night: items[1]?.name ?? "",
    dayTime: "08:00", nightTime: "20:00",
  };
  try {
    const s = JSON.parse(localStorage.getItem(key) ?? "null");
    if (s && valid(s, items)) {
      const { enabled, day, night, dayTime, nightTime } = s;
      return {enabled, day, night, dayTime, nightTime, applied: s.applied};
    }
  } catch { /* No usable local schedule. */ }
  return fallback;
}

function valid(rule: LookSchedule, items: SavedLook[]): boolean {
  return typeof rule.enabled === "boolean" &&
    typeof rule.dayTime === "string" && timePattern.test(rule.dayTime) &&
    typeof rule.nightTime === "string" && timePattern.test(rule.nightTime) &&
    rule.dayTime !== rule.nightTime && rule.day !== rule.night &&
    items.some(item => item.name === rule.day) && items.some(item => item.name === rule.night);
}

// Calendar times keep their local meaning across midnight and DST changes.
export function lookWindow(rule: LookSchedule, now: Date) {
  const boundaries: {at: number; name: string}[] = [];
  for (const offset of [-1, 0, 1]) {
    for (const slot of ["day", "night"] as const) {
      const [hour, minute] = rule[slot === "day" ? "dayTime" : "nightTime"].split(":").map(Number);
      const at = new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset, hour, minute).getTime();
      boundaries.push({at, name: rule[slot]});
    }
  }
  boundaries.sort((a,b) => a.at - b.at);
  const next = boundaries.findIndex(item => item.at > now.getTime());
  return {current: boundaries[next - 1], delay: boundaries[next].at - now.getTime()};
}

export function saveSchedule(rule: LookSchedule): boolean {
  if (!valid(rule, savedLooks())) return false;
  try {
    localStorage.setItem(key, JSON.stringify({...rule, applied:undefined}));
    refreshSchedule();
    return true;
  } catch { return false; }
}

export function forgetScheduledLook(name: string): void {
  try {
    const saved = JSON.parse(localStorage.getItem(key) ?? "null");
    if (saved && (saved.day === name || saved.night === name)) localStorage.removeItem(key);
  } catch { /* An unreadable rule cannot be activated. */ }
  refreshSchedule();
}

export function refreshSchedule(): boolean {
  clearTimeout(timeout);
  timeout = undefined;
  if (isServerLook()) return false;
  const items = savedLooks();
  const rule = readSchedule(items);
  if (!rule.enabled) return false;
  const { current, delay } = lookWindow(rule, new Date());
  timeout = setTimeout(onClockChange, delay);
  const chosen = items.find(item => item.name === current.name);
  if (!chosen) return false;
  // Do not undo a manual edit on focus, reload or resume within the same period.
  if (rule.applied === current.at) return false;
  updateAppearance({ ...chosen.style, useThemeWallpaper: chosen.useThemeWallpaper ?? true });
  if (appearanceSaved()) {
    try { localStorage.setItem(key, JSON.stringify({...rule, applied:current.at})); }
    catch { /* The change still took effect in the running client. */ }
  }
  return true;
}

function onClockChange(): void {
  if (refreshSchedule()) notify?.();
}

export function watchLookSchedule(onChange: () => void): void {
  if (!notify) {
    // No background polling. Recheck the local clock after sleep or a time zone change.
    window.addEventListener("focus", () => { if (timeout !== undefined) onClockChange(); });
  }
  notify = onChange;
  refreshSchedule();
}
