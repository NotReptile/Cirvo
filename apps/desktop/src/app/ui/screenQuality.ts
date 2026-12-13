import { t } from "../i18n";
import { uiContext } from "../state";
import type { ScreenShareQualityKey } from "../types";

export function renderScreenQualitySelect(): string {
  const cur = uiContext.state.screenShareQuality;
  const opts = (
    Object.keys(uiContext.SCREEN_SHARE_PRESETS) as ScreenShareQualityKey[]
  )
    .map(
      (k) =>
        `<option value="${k}"${k === cur ? " selected" : ""}>${k === "4k30" ? "4K30" : k}</option>`,
    )
    .join("");
  return `<select class="screen-quality-select ghost" aria-label="${t("voice.quality")}">${opts}</select>`;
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
