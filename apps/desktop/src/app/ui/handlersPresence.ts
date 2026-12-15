import { bindEvent, delegate } from "../dom";
import { requestRender as render } from "../runtime";
import { uiContext } from "../state";
import type { PresenceMode } from "../types";
import { savePresence, type PresencePatch } from "./loaders";

const statusBytes = 64;
const encoder = new TextEncoder();

function closeStatusMenu(): void {
  if (!uiContext.state.statusMenu) return;
  uiContext.state.statusMenu = null;
  render(new Set(["modal"]));
  uiContext.rootEl.querySelector<HTMLElement>("#open-status")?.focus({ preventScroll: true });
}

function fitStatusText(text: string): string {
  let bytes = 0;
  let length = 0;
  for (const char of text) {
    bytes += encoder.encode(char).length;
    if (bytes > statusBytes) break;
    length += char.length;
  }
  return text.slice(0, length);
}

async function applyStatusMenu(): Promise<void> {
  const { statusMenu: menu, me } = uiContext.state;
  if (!me || !menu || menu.request === "saving") return;

  // Правки подписи не продлевают уже запущенный таймер и не отменяют автостатус.
  const patch: PresencePatch = {};
  if (menu.pendingMode) {
    patch.mode = menu.pendingMode;
    if (patch.mode !== "online" && menu.draftMinutes) patch.durationMinutes = menu.draftMinutes;
  }
  const custom = menu.draftCustom?.trim();
  if (custom !== undefined && custom !== (me.customStatus ?? "")) patch.customStatus = custom;
  if (!patch.mode && patch.customStatus === undefined) return closeStatusMenu();

  menu.request = "saving";
  render(new Set(["modal"]));
  const saved = await savePresence(patch, "editor");
  if (uiContext.state.statusMenu !== menu) return;
  if (saved) return closeStatusMenu();
  menu.request = "error";
  render(new Set(["modal"]));
  uiContext.rootEl.querySelector<HTMLElement>(".status-menu-apply")?.focus({ preventScroll: true });
}

export function attachPresenceRegion(): void {
  const root = uiContext.rootEl;
  delegate(root, "#open-status", "click", () => {
    if (!uiContext.state.me || uiContext.state.statusMenu) return;
    uiContext.state.statusMenu = {
      pendingMode: null,
      draftMinutes: null,
      draftCustom: null,
      request: "idle",
    };
    render(new Set(["modal"]));
    root.querySelector<HTMLElement>('.status-menu-option[aria-checked="true"]')?.focus({ preventScroll: true });
  }, "presence-status-open");
  delegate(root, "[data-status-menu-close]", "click", closeStatusMenu, "presence-status-close");
  bindEvent(window, "keydown", (event) => {
    if (event.key === "Escape" && !event.isComposing && uiContext.state.statusMenu) {
      event.preventDefault();
      event.stopPropagation();
      closeStatusMenu();
    }
  }, "presence-menu-escape", true);

  const choices = ".status-menu [role=radio]";
  delegate<HTMLButtonElement, "click">(root, choices, "click", (_event, button) => {
    const { statusMenu: menu, me } = uiContext.state;
    if (!menu || !me || menu.request === "saving" || button.matches(":disabled")) return;
    const mode = button.dataset.statusMode as Exclude<PresenceMode, "offline"> | undefined;
    if (mode) {
      menu.pendingMode = mode === me.presenceMode && !me.autoIdle && menu.draftMinutes === null ? null : mode;
    } else {
      const current = menu.pendingMode ?? me.presenceMode;
      if (!current || current === "offline" || current === "online") return;
      menu.pendingMode = current;
      menu.draftMinutes = Number(button.dataset.minutes);
    }
    menu.request = "idle";
    render(new Set(["modal"]));
  }, "presence-status-mode");

  delegate<HTMLButtonElement, "keydown">(root, choices, "keydown", (event, button) => {
    const buttons = Array.from(button.closest('[role="radiogroup"]')!.querySelectorAll<HTMLButtonElement>('[role="radio"]'));
    const index = buttons.indexOf(button);
    const step = button.hasAttribute("data-status-mode") ? 2 : 3;
    const direction = event.key === "ArrowDown" ? step : event.key === "ArrowUp" ? -step :
      event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
    if (!direction) return;
    event.preventDefault();
    const next = buttons[(index + direction + buttons.length) % buttons.length];
    next?.click();
    next?.focus({ preventScroll: true });
  }, "presence-status-keys");

  const custom = root.querySelector<HTMLInputElement>("#status-custom-input");
  const clear = root.querySelector<HTMLButtonElement>("#status-clear");
  const onCustomInput = () => {
    const menu = uiContext.state.statusMenu;
    if (!menu || !custom) return;
    menu.draftCustom = fitStatusText(custom.value);
    if (menu.draftCustom !== custom.value) custom.value = menu.draftCustom;
    if (clear) clear.disabled = !menu.draftCustom;
  };
  bindEvent(custom, "input", (event) => {
    if (!(event instanceof InputEvent && event.isComposing)) onCustomInput();
  }, "presence-custom-input");
  bindEvent(custom, "compositionend", onCustomInput, "presence-custom-composition");
  bindEvent(root.querySelector(".status-menu"), "submit", (event) => {
    event.preventDefault();
    void applyStatusMenu();
  }, "presence-submit");
  bindEvent(clear, "click", () => {
    if (!custom) return;
    custom.value = "";
    onCustomInput();
    custom.focus();
  }, "presence-custom-clear");
}
