import { t } from "../i18n";
import { participantVolumes } from "../../call/participantVolumes";
import { remoteAudioRouter } from "../../call/remoteAudio";
import { bindEvent, delegate } from "../dom";
import { requestRender as render } from "../runtime";
import { uiContext } from "../state";
import type { VoiceVolumeMenuState } from "../types";
import { describePeer } from "./callView";
import { resolveVoiceAppearance } from "./profileAppearance";
import { syncRemoteAudio } from "./voiceView";

const MENU_WIDTH = 280;
const MENU_HEIGHT = 260;

// ПКМ открывает меню громкости для участника voice-канала (плитка) и для
// 1-к-1 собеседника (call-video-tile.remote). Делегирование с корня, а не
// привязка к каждой плитке: не зависит от порядка перерисовки и флагов на
// узлах, которые переживают morphdom.
function openVolumeMenu(ev: MouseEvent, menu: Omit<VoiceVolumeMenuState, "x" | "y">,
  left = ev.clientX, top = ev.clientY): void {
  ev.preventDefault();
  const x = Math.max(8, Math.min(left, window.innerWidth - MENU_WIDTH));
  const y = Math.max(8, Math.min(top, window.innerHeight - MENU_HEIGHT));
  uiContext.state.voiceVolumeMenu = { ...menu, x, y };
  render();
}

export function attachVoiceVolumeRegion(): void {
  delegate<HTMLButtonElement, "click">(uiContext.rootEl, "[data-voice-screen-volume]", "click", (ev, button) => {
    const snapshot = uiContext.state.voiceSnapshot;
    const source = snapshot?.participants.find(p => p.sessionId === button.dataset.voiceScreenVolume);
    if (!source?.screenSharing || source.sessionId === snapshot?.selfSessionId || source.watchingScreen === false) return;
    const rect = button.getBoundingClientRect();
    openVolumeMenu(ev, {
      userId: source.userId, key: source.sessionId, label: resolveVoiceAppearance(source).name, streamOnly: true,
    }, rect.right - MENU_WIDTH, rect.bottom + 5);
    uiContext.rootEl.querySelector<HTMLInputElement>('.voice-volume-menu [data-volume-kind="screen"]')?.focus();
  }, "voice-screen-volume");
  const closeBtn = uiContext.rootEl.querySelector<HTMLElement>("[data-voice-volume-close]");
  if (closeBtn) {
    bindEvent(
      closeBtn,
      "click",
      () => {
        uiContext.state.voiceVolumeMenu = null;
        render();
      },
      "bind-467454",
    );
  }

  delegate<HTMLElement, "contextmenu">(
    uiContext.rootEl,
    ".call-video-tile.remote, .call-bar-info",
    "contextmenu",
    (ev) => {
      const snapshot = uiContext.state.callSnapshot;
      const label = snapshot ? describePeer(snapshot.peerUserId) : t("call.otherParticipant");
      openVolumeMenu(ev, { key: "call-remote", label, userId: null });
    },
    "delegate-call-tile-menu",
  );

  // Слайдеры обновляют громкость напрямую — без render(), иначе слайдер
  // пересоздавался бы на каждом движении и терял захват указателя.
  for (const slider of uiContext.rootEl.querySelectorAll<HTMLInputElement>("input[data-volume-kind]")) {
    const kind = slider.dataset.volumeKind;
    if (kind !== "voice" && kind !== "screen" && kind !== "call") continue;
    bindEvent(
      slider,
      "input",
      () => {
        const menu = uiContext.state.voiceVolumeMenu;
        if (!menu) return;
        const value = Math.max(0, Math.min(200, Number(slider.value))) / 100;
        const valueEl = slider.closest(".voice-volume-group")?.querySelector<HTMLElement>(".voice-volume-value");
        if (valueEl) valueEl.textContent = `${Math.round(value * 100)}%`;
        if (kind === "call") {
          uiContext.state.voiceVolumes[menu.key] = value;
          syncRemoteAudio();
          return;
        }
        if (!menu.userId) return;
        participantVolumes.set(menu.userId, kind, value);
        syncRemoteAudio();
      },
      `bind-volume-${kind}`,
    );
  }

  const resetBtn = uiContext.rootEl.querySelector<HTMLElement>("[data-voice-volume-reset]");
  if (resetBtn) {
    bindEvent(
      resetBtn,
      "click",
      () => {
        const menu = uiContext.state.voiceVolumeMenu;
        if (!menu) return;
        if (menu.userId && menu.streamOnly) {
          participantVolumes.set(menu.userId, "screen", 1);
          syncRemoteAudio();
        } else if (menu.userId) {
          participantVolumes.reset(menu.userId);
          remoteAudioRouter.setVolume(`voice:${menu.key}`, 1);
          remoteAudioRouter.setVolume(`screen:${menu.key}`, 1);
          syncRemoteAudio();
        } else {
          delete uiContext.state.voiceVolumes[menu.key];
        }
        uiContext.state.voiceVolumeMenu = null;
        render();
      },
      "bind-468635",
    );
  }
}
