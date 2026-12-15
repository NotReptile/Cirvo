// Комбинации голосовых действий регистрируются в global-shortcut.
// Одиночные клавиши голосовых команд на Windows не резервируются за Cirvo.
// При ошибке регистрации и в веб-клиенте остаётся оконный обработчик.

import { isTextEntry, scopeOf, unmodified, type ActionId, type Binding, type KeyChord } from "./hotkeys";

let pluginPromise: Promise<typeof import("@tauri-apps/plugin-global-shortcut") | null> | null = null;

// Лениво грузим плагин: на web-сборке `__TAURI_INTERNALS__` отсутствует и
// импорт упадёт. Кешируем результат — повторные попытки не нужны.
async function loadPlugin(): Promise<typeof import("@tauri-apps/plugin-global-shortcut") | null> {
  if (pluginPromise) return pluginPromise;
  pluginPromise = (async () => {
    if (typeof window === "undefined") return null;
    const w = window as unknown as { __TAURI_INTERNALS__?: unknown };
    if (!w.__TAURI_INTERNALS__) {
      console.info("[global-shortcut] не Tauri-окружение — глобальные хоткеи недоступны (фоллбэк на window-listener)");
      return null;
    }
    try {
      return await import("@tauri-apps/plugin-global-shortcut");
    } catch (err) {
      console.warn("[global-shortcut] плагин не загрузился:", err);
      return null;
    }
  })();
  return pluginPromise;
}

// Конвертация KeyChord в строку-accelerator, которую понимает плагин.
// Формат: `Ctrl+Shift+M`, `Alt+F4`, `CommandOrControl+K`. Mac-modifier
// CommandOrControl не используем — наши binding'и уже знают про Ctrl vs Meta.
// Для кодов клавиш: KeyM → M, Digit1 → 1, ArrowUp → Up, Backquote → `,
// F1..F12 → как есть.
function chordToAccelerator(chord: KeyChord): string | null {
  const parts: string[] = [];
  if (chord.ctrl) parts.push("Ctrl");
  if (chord.alt) parts.push("Alt");
  if (chord.shift) parts.push("Shift");
  if (chord.meta) parts.push("Super");
  const key = codeToKey(chord.code);
  if (!key) return null;
  parts.push(key);
  return parts.join("+");
}

function codeToKey(code: string): string | null {
  if (code.startsWith("Key") && code.length === 4) return code.slice(3); // KeyM → M
  if (code.startsWith("Digit") && code.length === 6) return code.slice(5); // Digit1 → 1
  if (code.startsWith("F") && /^F[1-9][0-9]?$/.test(code)) return code; // F1..F12
  if (code.startsWith("Arrow")) return code.slice(5); // ArrowUp → Up
  const map: Record<string, string> = {
    Backquote: "`",
    Minus: "-",
    Equal: "=",
    BracketLeft: "[",
    BracketRight: "]",
    Backslash: "\\",
    Semicolon: ";",
    Quote: "'",
    Comma: ",",
    Period: ".",
    Slash: "/",
    Space: "Space",
    Enter: "Enter",
    Escape: "Escape",
    Tab: "Tab",
    Backspace: "Backspace"
  };
  return map[code] ?? null;
}

// Регистрируем только голосовые действия. У каждого есть собственная область
// действия. Выбранные в настройках одиночные клавиши на Windows не резервируем.
const GLOBAL_ACTION_IDS = [
  "toggle-mute", "toggle-deafen", "toggle-camera", "toggle-screen-share",
  "voice-disconnect", "push-to-talk",
] as const satisfies readonly ActionId[];
export type VoiceAction = typeof GLOBAL_ACTION_IDS[number];
export function isGlobalEligible(id: ActionId): id is VoiceAction {
  return GLOBAL_ACTION_IDS.some(key => id === key);
}

interface ActionHandlers {
  tap?: () => void;
  down?: () => void;
  up?: () => void;
  cancel?: () => void;
}

export type GlobalStatus = "registered" | "ready" | "failed" | "bare" | "unsupported" | "off";
type Target =
  | { kind: "plugin"; key: string; session: string | null }
  | { kind: "single"; key: string; session: string | null }
  | { kind: "off" | "failed" | "bare" | "ready" };
type Targets = Map<VoiceAction, Target>;
export interface VoiceKeySession { conversation: string | null; ptt: boolean }
let currentSession: VoiceKeySession = { conversation: null, ptt: false };
let desired: Targets = new Map();
const registered: Targets = new Map();
const handlers = new Map<VoiceAction, ActionHandlers>();
const statusMap = new Map<VoiceAction, GlobalStatus>();
let pluginLoaded = false;
let syncPending = Promise.resolve();
let onStatusChange: (() => void) | null = null;

export function getGlobalStatus(id: ActionId): GlobalStatus {
  if (!isGlobalEligible(id)) return "off";
  return pluginLoaded ? statusMap.get(id) ?? "off" : "unsupported";
}

export function isGlobalSupported(): boolean {
  return pluginLoaded;
}

export function setHandlers(id: VoiceAction, h: ActionHandlers): void {
  handlers.set(id, h);
}

export function setStatusChangeListener(fn: () => void): void {
  onStatusChange = fn;
}

export function globalHandles(id: ActionId): boolean {
  return isGlobalEligible(id) && statusMap.get(id) === "registered" &&
    registered.has(id) && registered.get(id) === desired.get(id);
}

function targetFor(id: VoiceAction, b: Binding, context: VoiceKeySession): Target {
  const c = b.chord;
  if (!c || !b.enabled || scopeOf(id, b) === "app") return {kind:"off"};
  const talk = id === "push-to-talk";
  const session = talk && !context.ptt ? null : context.conversation;
  if (unmodified(c)) {
    if (typeof navigator !== "undefined" && navigator.userAgent.includes("Windows")) {
      return { kind:"single", key:c.code, session };
    }
    if (!/^F([1-9]|1\d|2[0-4])$/.test(c.code)) return {kind:"bare"};
  }
  if (talk && !session) return {kind:"ready"};
  const key = chordToAccelerator(c);
  return key ? {kind:"plugin", key, session: talk ? session : null} : {kind:"failed"};
}

// Инвалидация синхронна: даже до конца unregister старый callback уже не
// имеет права открывать микрофон. Неизменные назначения остаются на месте.
export function syncGlobalShortcuts(getBinding: (id: ActionId) => Binding, session = currentSession): Promise<void> {
  currentSession = session;
  const next: Targets = new Map();
  for (const id of GLOBAL_ACTION_IDS) {
    const target = targetFor(id, getBinding(id), session);
    const prev = desired.get(id);
    const same = prev && prev.kind === target.kind && (!("key" in target) ||
      ("key" in prev && target.key === prev.key && target.session === prev.session));
    next.set(id, same ? prev : target);
  }
  desired = next;
  syncPending = syncPending.catch(() => {}).then(() => registerBindings(next));
  return syncPending;
}

function dispatch(id: VoiceAction, target: Target, pressed: boolean) {
  if (desired.get(id) !== target || !globalHandles(id)) return;
  const h = handlers.get(id);
  if (!pressed) {
    h?.up?.();
    return;
  }
  if (target.kind === "single" && document.hasFocus() && isTextEntry(document.activeElement)) return;
  if (h?.tap) h.tap();
  else h?.down?.();
}

// Все одиночные клавиши используют один наблюдатель. Смена сеанса, клавиши
// или области закрывает старый канал. При ошибке остаётся обработчик окна.
let currentListener: object | null = null;
async function syncWindowsKeys(next: Targets) {
  const singles: Targets = new Map([...next].filter(([,target]) => target.kind === "single"));
  const stale = [...registered].some(([id,t]) => t.kind === "single" && singles.get(id) !== t);
  if (!stale && [...singles].every(([id,t]) => registered.get(id) === t)) return;
  // При перезапуске наблюдателя отпускание может попасть в старый канал.
  if (registered.get("push-to-talk")?.kind === "single") handlers.get("push-to-talk")?.cancel?.();
  for (const [id,t] of registered) if (t.kind === "single") registered.delete(id);
  const listener = {};
  currentListener = listener;
  const bindings: Partial<Record<VoiceAction, { code:string; active:boolean }>> = {};
  for (const [id, t] of singles) {
    if (t.kind === "single") bindings[id] = {code:t.key, active:!!t.session};
    statusMap.set(id, "failed");
  }
  try {
    const { Channel, invoke } = await import("@tauri-apps/api/core");
    const changes = new Channel<{action:VoiceAction; pressed:boolean}>();
    changes.onmessage = ({action, pressed}) => {
      const t = singles.get(action);
      if (currentListener === listener && t?.kind === "single" && t.session) dispatch(action,t,pressed);
    };
    const accepted = await invoke<VoiceAction[]>("configure_voice_keys", {bindings,changes});
    for (const id of accepted) {
      const t = singles.get(id);
      if (t?.kind !== "single") continue;
      if (id === "push-to-talk") handlers.get(id)?.cancel?.();
      registered.set(id, t);
      statusMap.set(id, t.session ? "registered" : "ready");
    }
  } catch {
    currentListener = null;
  }
}

async function registerBindings(next: Targets): Promise<void> {
  const plugin = await loadPlugin();
  if (next !== desired) return;
  pluginLoaded = !!plugin;
  if (!plugin) {
    onStatusChange?.();
    return;
  }
  // Сперва освободить все изменённые комбинации. Иначе при переназначении
  // с одной строки на другую старая регистрация может оставить конфликт.
  for (const [id, t] of registered) {
    if (t.kind !== "plugin" || t === next.get(id)) continue;
    registered.delete(id);
    try { await plugin.unregister(t.key); } catch { /* уже снята */ }
  }
  if (next !== desired) return;
  await syncWindowsKeys(next);
  for (const [id,t] of next) {
    if (next !== desired) return;
    if (t.kind === "single") continue;
    if (t.kind !== "plugin") {
      statusMap.set(id,t.kind);
      continue;
    }
    if (registered.get(id) === t) continue;
    try {
      await plugin.register(t.key, event => dispatch(id,t,event.state === "Pressed"));
      if (id === "push-to-talk") handlers.get(id)?.cancel?.();
      registered.set(id,t);
      statusMap.set(id,"registered");
    } catch {
      statusMap.set(id,"failed");
    }
  }
  if (next === desired) onStatusChange?.();
}

export async function unregisterAllGlobalShortcuts(): Promise<void> {
  desired = new Map();
  currentSession = { conversation:null, ptt:false };
  await syncPending.catch(() => {});
  await syncWindowsKeys(desired);
  const plugin = await loadPlugin();
  try { await plugin?.unregisterAll(); } catch { /* уже сняты */ }
  registered.clear();
  statusMap.clear();
}

export async function isTauriDesktop(): Promise<boolean> {
  return (await loadPlugin()) !== null;
}
