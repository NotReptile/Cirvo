import { participantVolumes } from "../../call/participantVolumes";
import { bindEvent } from "../dom";
import { t } from "../i18n";
import { icon } from "../icons";
import { requestRender } from "../runtime";
import { uiContext } from "../state";
import { escapeHtml } from "../util/html";
import { musicAvatar, musicBotBanner, musicBotName, renderMusicBanner } from "./musicIdentity";
import { showMusicPlayer } from "./musicPlayer";
import { findVoiceTarget } from "./voiceParticipantActions";
import { syncRemoteAudio } from "./voiceView";

type MusicProfile = { userId: string; name: string; channelId: string };

export function getMusicProfile(userId: string, anchor?: HTMLElement): MusicProfile | undefined {
  const item = anchor?.closest<HTMLElement>("[data-voice-channel]");
  const channelId = item?.dataset.voiceChannel;
  const sessionId = item?.dataset.voiceInlineSession || item?.dataset.voiceTile;
  const voice = findVoiceTarget(userId, channelId && sessionId ? {channelId, sessionId} : undefined);
  if (voice?.participant.bot !== "music") return;
  return { userId, name: musicBotName(voice.participant.displayName), channelId: voice.channel.id };
}

export function renderMusicProfile({ userId, name, channelId }: MusicProfile, close: string): string {
  const value = Math.round(participantVolumes.get(userId, "music") * 100);
  const mute = participantVolumes.isMuted(userId);
  const muteLabel = t(mute ? "menu.voice.unlocalMute" : "menu.voice.localMute");
  const joined = uiContext.state.voiceSnapshot?.channelId === channelId;
  return `<div class="music-profile">
    <div class="user-profile-banner" aria-hidden="true">${renderMusicBanner(musicBotBanner(), channelId)}</div>${close}
    <div class="music-profile-body">
      <div class="music-profile-identity">
        ${musicAvatar(76, true)}
        <div>
          <div class="user-profile-name" dir="auto" data-music-name>${escapeHtml(musicBotName(name))}</div>
          <span class="music-profile-role">${t("admin.musicBot")}</span>
        </div>
      </div>
      <label class="music-profile-volume">
        <span>${t("volume.music")}</span><output>${value}%</output>
        <input type="range" min="0" max="100" step="1" value="${value}" aria-label="${t("volume.music")}" />
      </label>
      <div class="music-profile-controls">
        ${joined ? `<button type="button" class="primary" data-music-open>${icon("music",{size:16})}${t("music.openPlayer")}</button>` : ""}
        <button type="button" class="ghost" data-music-mute aria-pressed="${mute}" title="${muteLabel}" aria-label="${muteLabel}">
          ${icon(mute ? "headphones" : "headphones-off", {size:17})}${joined ? "" : `<span>${muteLabel}</span>`}
        </button>
      </div>
    </div>
  </div>`;
}

export function bindMusicProfile(popup: HTMLElement, { userId, channelId }: MusicProfile): void {
  const slider = popup.querySelector<HTMLInputElement>(".music-profile-volume input");
  const mute = popup.querySelector<HTMLButtonElement>("[data-music-mute]");
  const open = popup.querySelector<HTMLButtonElement>("[data-music-open]");
  if (slider) bindEvent(slider, "input", () => {
    participantVolumes.set(userId, "music", slider.valueAsNumber / 100);
    popup.querySelector("output")!.textContent = slider.value + "%";
    syncRemoteAudio();
  }, "music-volume");
  if (mute) bindEvent(mute, "click", () => {
    participantVolumes.setMuted(userId, !participantVolumes.isMuted(userId));
    syncRemoteAudio();
    requestRender();
  }, "music-mute");
  if (open) bindEvent(open, "click", () => {
    if (channelId !== uiContext.state.voiceSnapshot?.channelId || !showMusicPlayer()) {
      uiContext.state.status = t("music.stateError");
    }
    uiContext.state.modal = null;
    uiContext.state.userProfileTarget = null;
    requestRender();
  }, "music-open");
}
