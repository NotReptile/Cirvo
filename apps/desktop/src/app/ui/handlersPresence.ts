import { bindEvent, delegate } from "../dom";
import { t } from "../i18n";
import { requestRender as render } from "../runtime";
import { uiContext } from "../state";
import type { AppState, PresenceMode } from "../types";
import { saveCustomStatus, saveStatus } from "./loaders";

type StatusMenu = NonNullable<AppState["statusMenu"]>;
const saveDelayMs = 550;
const statusBytes = 64;
const encoder = new TextEncoder();
let customTimer: ReturnType<typeof setTimeout> | null = null;
let modeWrite = 0;
let customWrite = 0;

export function polishStatusMenu(): void {
  bindEvent(window, "resize", polishStatusMenu, "presence-menu-resize");
  const menu = uiContext.rootEl.querySelector<HTMLElement>(".status-menu");
  const anchor = uiContext.rootEl.querySelector<HTMLElement>("#open-status");
  if (!menu || !anchor) return;
  const margin = 8;
  const rect = anchor.getBoundingClientRect();
  const profile = anchor.closest(".user-profile-popup")?.getBoundingClientRect() ?? rect;
  const { width, height } = menu.getBoundingClientRect();
  const fitsBeside = profile.right + margin + width <= innerWidth - margin;
  const x = fitsBeside ? profile.right + margin : rect.left;
  const y = fitsBeside ? rect.top : rect.bottom + margin + height <= innerHeight - margin
    ? rect.bottom + margin
    : rect.top - margin - height;
  menu.style.left = `${Math.max(margin, Math.min(x, innerWidth - margin - width))}px`;
  menu.style.top = `${Math.max(margin, Math.min(y, innerHeight - margin - height))}px`;
  const beside = menu.getBoundingClientRect();
  menu.classList.toggle("duration-left", beside.right + 120 > innerWidth && beside.left >= 120);
  menu.classList.toggle("duration-inset", beside.right + 120 > innerWidth && beside.left < 120);
  menu.style.visibility = "visible";
}

function updateFeedback(menu: StatusMenu): void {
  const feedback = uiContext.rootEl.querySelector("[data-status-feedback]");
  if (!feedback) return;
  feedback.textContent = t(`presence.menu.${menu.customState}`);
  feedback.classList.toggle("is-error", menu.customState === "error");
}

function flushCustomStatus(menu: StatusMenu): void {
  if (customTimer) clearTimeout(customTimer);
  customTimer = null;
  if (!menu.customDirty || uiContext.state.statusMenu !== menu) return;
  const version = ++customWrite;
  menu.customDirty = false;
  menu.customState = "saving";
  updateFeedback(menu);
  void saveCustomStatus(menu.draftCustom.trim()).then((saved) => {
    if (uiContext.state.statusMenu !== menu || version !== customWrite || menu.customDirty) return;
    menu.customState = saved ? "saved" : "error";
    menu.customDirty = !saved;
    updateFeedback(menu);
  });
}

function closeStatusMenu(): void {
  const menu = uiContext.state.statusMenu;
  if (!menu) return;
  flushCustomStatus(menu);
  uiContext.state.statusMenu = null;
  render(new Set(["presence"]));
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

export function attachPresenceRegion(): void {
  const root = uiContext.rootEl;
  const open = (focus: boolean) => {
    if (!uiContext.state.me) return;
    if (uiContext.state.statusMenu) return;
    uiContext.state.statusMenu = {
      pendingMode: null,
      draftCustom: uiContext.state.me.customStatus ?? "",
      customDirty: false,
      customState: "idle",
    };
    render(new Set(["presence"]));
    if (focus) root.querySelector<HTMLElement>('.status-menu-option[aria-checked="true"]')?.focus({ preventScroll: true });
  };
  delegate(root, "#open-status", "click", () => open(true), "presence-status-open");
  delegate(root, "#open-status", "pointerover", (event, anchor) => {
    if (event.pointerType === "mouse" && !uiContext.state.statusMenu) {
      window.setTimeout(() => { if (anchor.isConnected && anchor.matches(":hover")) open(false); }, 180);
    }
  }, "presence-status-hover");

  delegate(root, "[data-status-menu-close]", "click", closeStatusMenu, "presence-status-close");
  bindEvent(window, "keydown", (event) => {
    if (event.key === "Escape" && uiContext.state.statusMenu) {
      event.preventDefault();
      event.stopPropagation();
      closeStatusMenu();
    }
  }, "presence-menu-escape", true);

  delegate<HTMLButtonElement, "click">(root, "[data-status-mode], [data-duration-mode]", "click", (_event, button) => {
    const menu = uiContext.state.statusMenu;
    const mode = (button.dataset.statusMode ?? button.dataset.durationMode) as PresenceMode | undefined;
    if (!menu || !mode) return;
    const version = ++modeWrite;
    menu.pendingMode = mode;
    const request = saveStatus(mode, false, Number(button.dataset.minutes || 0));
    render(new Set(["presence"]));
    void request.then(() => {
      if (uiContext.state.statusMenu === menu && modeWrite === version) {
        menu.pendingMode = null;
        render(new Set(["presence"]));
      }
    });
  }, "presence-status-mode");

  delegate<HTMLButtonElement, "keydown">(root, "[data-status-mode]", "keydown", (event, button) => {
    const buttons = Array.from(root.querySelectorAll<HTMLButtonElement>("[data-status-mode]"));
    const index = buttons.indexOf(button);
    const direction = event.key === "ArrowDown" || event.key === "ArrowRight" ? 1 :
      event.key === "ArrowUp" || event.key === "ArrowLeft" ? -1 : 0;
    if (!direction) return;
    event.preventDefault();
    const next = buttons[(index + direction + buttons.length) % buttons.length];
    next?.click();
    next?.focus();
  }, "presence-status-mode-keys");

  const custom = root.querySelector<HTMLInputElement>("#status-custom-input");
  const clear = root.querySelector<HTMLButtonElement>("#status-clear");
  const onCustomInput = () => {
    const menu = uiContext.state.statusMenu;
    if (!menu || !custom) return;
    menu.draftCustom = fitStatusText(custom.value);
    if (menu.draftCustom !== custom.value) custom.value = menu.draftCustom;
    if (clear) clear.disabled = !menu.draftCustom;
    menu.customDirty = true;
    menu.customState = "idle";
    updateFeedback(menu);
    if (customTimer) clearTimeout(customTimer);
    customTimer = setTimeout(() => flushCustomStatus(menu), saveDelayMs);
  };
  bindEvent(custom, "input", (event) => {
    if (!(event instanceof InputEvent && event.isComposing)) onCustomInput();
  }, "presence-custom-input");
  bindEvent(custom, "compositionend", onCustomInput, "presence-custom-composition");
  bindEvent(custom, "blur", () => {
    if (uiContext.state.statusMenu) flushCustomStatus(uiContext.state.statusMenu);
  }, "presence-custom-blur");
  bindEvent(root.querySelector(".status-menu-custom"), "submit", (event) => {
    event.preventDefault();
    if (uiContext.state.statusMenu) flushCustomStatus(uiContext.state.statusMenu);
  }, "presence-custom-enter");
  bindEvent(clear, "click", () => {
    const menu = uiContext.state.statusMenu;
    if (!menu || !custom) return;
    menu.draftCustom = "";
    menu.customDirty = true;
    custom.value = "";
    if (clear) clear.disabled = true;
    flushCustomStatus(menu);
    custom.focus();
  }, "presence-custom-clear");
}
