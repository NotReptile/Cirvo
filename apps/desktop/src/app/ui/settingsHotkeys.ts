import { confirmDialog } from "../dialogs";

import { delegate } from "../dom";

import type { ActionDef, ActionId, KeyChord } from "../hotkeys";

import {
  chordFromEvent,
  formatChord,
  getActions as getHotkeyActions,
  getBinding as getHotkeyBinding,
  resetBinding as resetHotkeyBinding,
  setBindingChord as setHotkeyChord,
  setBindingEnabled as setHotkeyEnabled,
  scopeOf,
  setBindingScope,
  unmodified,
} from "../hotkeys";

import { t } from "../i18n";

import { icon } from "../icons";

import { requestRender as render } from "../runtime";

import { uiContext } from "../state";

import { syncGlobalShortcuts, getGlobalStatus, isGlobalEligible, isGlobalSupported } from "../tauriHotkeys";

import { escapeHtml } from "../util/html";

// Wave 6: лейблы хоткеев. Сами defs живут в hotkeys.ts (самодостаточный
// модуль без i18n-зависимости) — переводим на рендере: t("hk.<id>") с
// fallback'ом на def.label, если ключа в словаре нет (новые action'ы
// не сломаются до добавления перевода).
export function hkLabel(def: ActionDef): string {
  const key = `hk.${def.id}`;
  const s = t(key);
  return s === key ? def.label : s;
}

export function hkDesc(def: ActionDef): string {
  if (!def.description) return "";
  const key = `hk.${def.id}.desc`;
  const s = t(key);
  return s === key ? def.description : s;
}

export function renderSettingsHotkeysTab(): string {
  const actions = getHotkeyActions();
  // K.3: предвычисляем словарь chord → ActionId[] чтобы подсветить
  // конфликты. Только enabled-binding'и с непустым chord'ом считаются.
  const conflictMap = new Map<string, ActionDef[]>();
  for (const a of actions) {
    const b = getHotkeyBinding(a.id);
    if (!b.enabled || !b.chord) continue;
    const sig = formatChord(b.chord);
    const list = conflictMap.get(sig) ?? [];
    list.push(a);
    conflictMap.set(sig, list);
  }
  const byCategory = new Map<ActionDef["category"], ActionDef[]>();
  for (const a of actions) {
    const list = byCategory.get(a.category) ?? [];
    list.push(a);
    byCategory.set(a.category, list);
  }
  const sections = Array.from(byCategory.entries())
    .map(([cat, list]) => {
      const rows = list.map((a) => renderHotkeyRow(a, conflictMap)).join("");
      return `
        <div class="settings-section">
          <h3>${escapeHtml(t(`hk.cat.${cat}`))}</h3>
          <div class="hotkeys-list">${rows}</div>
        </div>
      `;
    })
    .join("");
  // #5c: статус глобальных хоткеев. Если плагин не загрузился (web) или
  // часть биндингов не зарегистрировалась — показываем баннер, чтобы было
  // видно, почему хоткеи не работают в свёрнутом окне.
  const globalBanner = (() => {
    if (!isGlobalSupported()) {
      return `<div class="settings-hint settings-hint-warn">${t("hk.global.unsupported")}</div>`;
    }
    const failed = getHotkeyActions().filter(
      (a) => getGlobalStatus(a.id) === "failed",
    );
    const bare = getHotkeyActions().filter(
      (a) => getGlobalStatus(a.id) === "bare",
    );
    const parts: string[] = [];
    if (bare.length > 0) {
      parts.push(
        `<div class="settings-hint settings-hint-warn">${t("hk.global.bare", { list: escapeHtml(bare.map(hkLabel).join(", ")) })}</div>`,
      );
    }
    if (failed.length > 0) {
      parts.push(
        `<div class="settings-hint settings-hint-warn">${t("hk.global.failed", { list: escapeHtml(failed.map(hkLabel).join(", ")) })} <button type="button" class="ghost" id="hotkey-retry">${t("hk.global.retry")}</button></div>`,
      );
    }
    return parts.join("");
  })();
  return `
    <p class="shortcut-tip">${icon("keyboard",{size:18})}${t("hk.intro")}</p>
    ${globalBanner}
    ${sections}
  `;
}

function scopePicker(def: ActionDef, label: string): string {
  if (!isGlobalEligible(def.id) || !isGlobalSupported()) return "";
  const b = getHotkeyBinding(def.id);
  const scope = scopeOf(def.id, b);
  const status = getGlobalStatus(def.id);
  const failed = status === "failed" || status === "bare";
  const tip = failed ? "hk.badge.fail" : b.chord && unmodified(b.chord) ? "hk.scope.single" : "hk.badge.ok";
  return `<div class="hotkeys-scope" role="group" aria-label="${t("hk.scope.label", {action: label})}">
    <button type="button" data-hotkey-scope="${def.id}" data-scope="app"
      aria-pressed="${scope === "app"}" data-tooltip="${t("hk.scope.focus")}" ${!b.enabled ? "disabled" : ""}>${t("hk.scope.app")}</button>
    <button type="button" data-hotkey-scope="${def.id}" data-scope="global"
      class="${failed && scope === "global" ? "failed" : ""}"
      aria-pressed="${scope === "global"}" data-tooltip="${t(tip)}" ${!b.enabled ? "disabled" : ""}>${icon("globe",{size:13})}${t("hk.scope.global")}</button>
  </div>`;
}

export function renderHotkeyRow(
  def: ActionDef,
  conflicts: Map<string, ActionDef[]>,
): string {
  const b = getHotkeyBinding(def.id);
  const isCapturing = uiContext._capturingActionId === def.id;
  const chordLabel = isCapturing ? t("hk.capture") : formatChord(b.chord);
  // K.3: ищем тех, кто тоже сидит на этом chord'е. Если список >1 —
  // подсвечиваем warning + tooltip с именами других.
  const sig = b.chord ? formatChord(b.chord) : "";
  const others = b.enabled && sig
    ? (conflicts.get(sig) ?? []).filter((a) => a.id !== def.id)
    : [];
  const conflictBadge =
    others.length > 0
      ? `<span class="hotkeys-conflict" data-tooltip="${t("hk.conflict", { list: escapeHtml(others.map(hkLabel).join(", ")) })}">⚠</span>`
      : "";
  const desc = hkDesc(def);
  const label = escapeHtml(hkLabel(def));
  const isDefault = b.enabled && formatChord(b.chord) === formatChord(def.defaultChord) &&
    scopeOf(def.id, b) === scopeOf(def.id, { chord: def.defaultChord, enabled: true });
  return `
    <div class="hotkeys-row ${b.enabled ? "" : "disabled"} ${others.length > 0 ? "has-conflict" : ""}" data-hotkey-row="${def.id}">
      <label class="hotkeys-toggle" data-tooltip="${b.enabled ? t("hk.toggle.off") : t("hk.toggle.on")}">
        <input type="checkbox" data-hotkey-toggle="${def.id}" aria-label="${escapeHtml(hkLabel(def))}" ${b.enabled ? "checked" : ""} />
        <span class="hotkeys-toggle-track"></span>
      </label>
      <div class="hotkeys-info">
        <div class="hotkeys-label">${label} ${conflictBadge}</div>
        ${desc ? `<div class="hotkeys-desc">${escapeHtml(desc)}</div>` : ""}
      </div>
      ${scopePicker(def, label)}
      <button class="hotkeys-chord ${isCapturing ? "capturing" : ""}" data-hotkey-capture="${def.id}"
        aria-label="${label} · ${escapeHtml(chordLabel)}" aria-pressed="${isCapturing}">
        ${escapeHtml(chordLabel)}
      </button>
      <button class="ghost hotkeys-reset" data-hotkey-reset="${def.id}" data-tooltip="${t("hk.reset")}"
        aria-label="${t("hk.reset")} · ${label}" ${isDefault ? "disabled" : ""}>
        ${icon("retry", { size: 15 })}
      </button>
      <button class="ghost hotkeys-clear" data-hotkey-clear="${def.id}" data-tooltip="${t("hk.clear")}" aria-label="${t("hk.clear")} · ${label}" ${b.chord ? "" : "disabled"}>
        ${icon("x", { size: 15 })}
      </button>
    </div>
  `;
}

function focusShortcut(id: ActionId, part: "capture" | "toggle" = "capture"): void {
  render();
  uiContext.rootEl.querySelector<HTMLElement>(`[data-hotkey-${part}="${id}"]`)?.focus({preventScroll:true});
}

// Reset and re-enable may also reuse a shortcut assigned to another action.
async function assignShortcut(id: ActionId, chord: KeyChord | null, apply: () => void, toggle = false): Promise<void> {
  uiContext._capturingActionId = null;
  const conflicts = !chord ? [] : getHotkeyActions().filter(other => {
    const b = getHotkeyBinding(other.id);
    return id !== other.id && b.enabled && b.chord && formatChord(b.chord) === formatChord(chord);
  });
  const part = toggle ? "toggle" : "capture";
  if (conflicts.length) {
    focusShortcut(id, part);
    const ok = await confirmDialog({
      title: t("hk.inUse"),
      body: t("hk.replaceConflict", {chord:formatChord(chord), actions:conflicts.map(hkLabel).join(", ")}),
      confirmLabel: t("hk.replace"),
      danger: true,
    });
    if (!ok) return;
    for (const other of conflicts) setHotkeyChord(other.id, null);
  }
  apply();
  focusShortcut(id, part);
}

export function attachSettingsHotkeysHandlers(): void {
  delegate<HTMLButtonElement, "click">(uiContext.rootEl, "#hotkey-retry", "click", async (_, button) => {
    button.disabled = true;
    try { await syncGlobalShortcuts(getHotkeyBinding); } finally { button.disabled = false; }
  }, "global-hotkeys-retry");
  if (
    uiContext.state.modal !== "settings" ||
    uiContext.state.settings.tab !== "hotkeys"
  ) {
    // Юзер ушёл с таба — отменяем capture, чтобы случайный keydown
    // не записался в чужой chord.
    uiContext._capturingActionId = null;
    return;
  }
  delegate<HTMLButtonElement, "click">(
    uiContext.rootEl,
    "[data-hotkey-scope]",
    "click",
    (_event, btn) => {
      const id = btn.dataset.hotkeyScope as ActionId | undefined;
      const scope = btn.dataset.scope;
      if (!id || !isGlobalEligible(id) || (scope !== "app" && scope !== "global")) return;
      uiContext._capturingActionId = null;
      if (scopeOf(id, getHotkeyBinding(id)) !== scope) setBindingScope(id, scope);
      render();
      uiContext.rootEl.querySelector<HTMLElement>(
        `[data-hotkey-scope="${id}"][data-scope="${scope}"]`,
      )?.focus({ preventScroll: true });
    },
    "hotkey-scope",
  );
  delegate<HTMLButtonElement, "click">(
    uiContext.rootEl,
    "[data-hotkey-capture]",
    "click",
    (_event, btn) => {
      const id = btn.dataset.hotkeyCapture as ActionId | undefined;
      if (!id) return;
      uiContext._capturingActionId =
        uiContext._capturingActionId === id ? null : id;
      focusShortcut(id);
    },
    "delegate-348175",
  );
  delegate<HTMLButtonElement, "click">(
    uiContext.rootEl,
    "[data-hotkey-reset]",
    "click",
    (_event, btn) => {
      const id = btn.dataset.hotkeyReset as ActionId | undefined;
      if (!id) return;
      const def = getHotkeyActions().find(a => a.id === id);
      if (def) void assignShortcut(id, def.defaultChord, () => resetHotkeyBinding(id));
    },
    "delegate-348493",
  );
  // K.1: «Снять привязку» — ставит chord=null, оставляя action в списке.
  delegate<HTMLButtonElement, "click">(
    uiContext.rootEl,
    "[data-hotkey-clear]",
    "click",
    (_event, btn) => {
      const id = btn.dataset.hotkeyClear as ActionId | undefined;
      if (!id) return;
      void assignShortcut(id, null, () => setHotkeyChord(id, null));
    },
    "delegate-348845",
  );
  delegate<HTMLInputElement, "change">(
    uiContext.rootEl,
    "[data-hotkey-toggle]",
    "change",
    (_event, cb) => {
      const id = cb.dataset.hotkeyToggle as ActionId | undefined;
      if (!id) return;
      const enabled = cb.checked;
      void assignShortcut(id, enabled ? getHotkeyBinding(id).chord : null, () => setHotkeyEnabled(id, enabled), true);
    },
    "delegate-349125",
  );
}

// Listener в installGlobalKeyboardShortcuts перехватывает keydown во
// время capture'а ДО основного dispatcher'а — иначе нажатие, например,
// Ctrl+K в capture-режиме открыло бы Quick Switcher вместо привязки.
export function maybeCaptureKey(ev: KeyboardEvent): boolean {
  const id = uiContext._capturingActionId;
  if (!id) return false;
  if (ev.key === "Escape") {
    uiContext._capturingActionId = null;
    ev.preventDefault();
    focusShortcut(id);
    return true;
  }
  const clear = ev.code === "Delete" || ev.code === "Backspace";
  const chord = clear ? null : chordFromEvent(ev);
  if (!clear && !chord) return true;
  ev.preventDefault();
  void assignShortcut(id, getHotkeyBinding(id).enabled ? chord : null, () => setHotkeyChord(id, chord));
  return true;
}
