import { t } from "../i18n";
import { queueRender } from "../runtime";
import { uiContext } from "../state";
import type { ScreenShareQualityKey } from "../types";

export function screenQualityChoices() {
  const keys = Object.keys(uiContext.SCREEN_SHARE_PRESETS) as ScreenShareQualityKey[];
  return keys.map(key => [key, key === "4k30" ? "4K30" : key] as const);
}

export function renderScreenQualitySelect(): string {
  const cur = uiContext.state.screenShareQuality;
  const opts = screenQualityChoices()
    .map(
      ([key, label]) =>
        `<option value="${key}"${key === cur ? " selected" : ""}>${label}</option>`,
    )
    .join("");
  return `<select class="screen-quality-select ghost" aria-label="${t("voice.quality")}">${opts}</select>`;
}

// Settings, the call bar and voice channels share the same preference.
export function selectScreenQuality(value: string): void {
  if (!Object.hasOwn(uiContext.SCREEN_SHARE_PRESETS, value) || value === uiContext.state.screenShareQuality) return;
  uiContext.state.screenShareQuality = value as ScreenShareQualityKey;
  try {
    localStorage.setItem(uiContext.SCREEN_SHARE_QUALITY_LS, value);
  } catch {
    // The preference still applies for this session if storage is unavailable.
  }
  applyScreenQuality();
  queueRender("voice", "call");
  if (uiContext.state.modal === "settings") queueRender("modal");
}

export function toggleScreenShare(manager: typeof uiContext.callMgr | typeof uiContext.voiceMgr) {
  return manager.toggleScreenShare(uiContext.SCREEN_SHARE_PRESETS[uiContext.state.screenShareQuality]);
}

export function applyScreenQuality(): void {
  const quality = uiContext.SCREEN_SHARE_PRESETS[uiContext.state.screenShareQuality];
  for (const manager of [uiContext.callMgr, uiContext.voiceMgr]) {
    if (manager.getSnapshot().screenSharing) void manager.applyScreenShareQuality(quality);
  }
}
