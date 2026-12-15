import type { VoiceParticipant, VoiceSnapshot } from "../../call/voiceChannelManager";
import { delegate } from "../dom";
import { t } from "../i18n";
import { icon } from "../icons";
import { uiContext } from "../state";
import { escapeHtml } from "../util/html";
import { resolveVoiceAppearance } from "./profileAppearance";
import { getPinnedSession, selectStream } from "./voiceLayout";
import { stopWatchingScreen } from "./voiceStageMedia";

function remoteScreens(snapshot: VoiceSnapshot): VoiceParticipant[] {
  return snapshot.participants.filter(p => p.sessionId !== snapshot.selfSessionId && p.screenSharing);
}

// On narrow windows the camera strip can extend beyond the right edge.
// The header gives access to every presenter, including off-screen tiles.
function presenter(source: VoiceParticipant): string {
  const name = escapeHtml(resolveVoiceAppearance(source).name);
  const watch = source.watchingScreen === false;
  const action = t(watch ? "voice.stream.watch" : "voice.stream.stop");
  return `<button type="button" class="ghost voice-watch-row" data-voice-watch-row="${escapeHtml(source.sessionId)}"
    data-tooltip="${name} · ${action}" aria-label="${name} · ${action}">
    ${icon(watch ? "play" : "screen-off",{size:15})}<bdi>${name}</bdi><span>${action}</span>
  </button>`;
}

// Old snapshots had no watchingScreen flag and always delivered each stream.
export function renderScreenSubscriptions(snapshot: VoiceSnapshot): string {
  const sources = remoteScreens(snapshot);
  if (!sources.length || typeof uiContext.voiceMgr.setAllScreenSubscriptions !== "function") return "";
  if (sources.length === 1) return `<div class="voice-watch-group">${presenter(sources[0])}</div>`;
  const total = sources.length;
  const watching = sources.filter(p => p.watchingScreen !== false).length;
  const all = t("voice.stream.all");
  const none = t("voice.stream.none");
  const count = t("voice.stream.count", {watching, total});
  return `<div class="voice-watch-group" role="group" aria-label="${t("voice.stream.list")}">
    <button type="button" class="voice-watch-count ghost" popovertarget="voice-presenters" aria-label="${t("voice.stream.list")} · ${count}" data-tooltip="${count}">
      ${watching} / ${total}${icon("chevron-down",{size:13})}
    </button>
    <div popover="auto" id="voice-presenters" class="voice-presenters">
      <strong>${t("voice.stream.list")}</strong>${sources.map(presenter).join("")}
    </div>
    <button type="button" class="ghost" data-voice-watch-all="yes" aria-label="${all}" data-tooltip="${all}" ${watching === total ? "disabled" : ""}>
      ${icon("screen", {size:15})}<span>${all}</span>
    </button>
    <button type="button" class="ghost" data-voice-watch-all="no" aria-label="${none}" data-tooltip="${none}" ${!watching ? "disabled" : ""}>
      ${icon("headphones", {size:15})}<span>${none}</span>
    </button>
  </div>`;
}

export function renderWatchButton(source: VoiceParticipant, name: string): string {
  if (!source.screenSharing || source.watchingScreen !== false) return "";
  const action = t("voice.stream.watch");
  const label = action + " · " + escapeHtml(name);
  return `<button type="button" class="voice-watch-start" data-voice-watch="${escapeHtml(source.sessionId)}"
    aria-label="${label}" data-tooltip="${label}">${icon("play", {size:15})}<span>${action}</span></button>`;
}

export function renderRemoteScreenTools(source: VoiceParticipant, name: string): string {
  const sid = escapeHtml(source.sessionId);
  const title = escapeHtml(name);
  const stop = t("voice.stream.stop");
  const volume = t("volume.screen");
  return `<button type="button" class="voice-tile-tool ghost" data-voice-screen-volume="${sid}"
    aria-label="${volume} · ${title}" data-tooltip="${volume}">${icon("channel-voice", {size:16})}</button>
    ${typeof uiContext.voiceMgr.setScreenSubscription === "function" ? `<button type="button" class="voice-tile-tool ghost" data-voice-unwatch="${sid}"
      aria-label="${stop} · ${title}" data-tooltip="${stop}">${icon("screen-off", {size:16})}</button>` : ""}`;
}

export function watchAllScreens(watch: boolean): void {
  const {voiceSnapshot} = uiContext.state;
  if (!voiceSnapshot?.channelId) return;
  if (!watch) for (const p of remoteScreens(voiceSnapshot)) stopWatchingScreen(p.sessionId);
  uiContext.voiceMgr.setAllScreenSubscriptions(watch);
}

export function attachScreenSubscriptions(root: HTMLElement): void {
  delegate<HTMLButtonElement, "click">(root, "[data-voice-watch], [data-voice-unwatch], [data-voice-watch-all], [data-voice-watch-row]", "click", (_event, button) => {
    const {voiceSnapshot, selectedChannelId} = uiContext.state;
    if (!voiceSnapshot?.channelId || selectedChannelId !== voiceSnapshot.channelId) return;
    const all = button.dataset.voiceWatchAll;
    if (all) {
      watchAllScreens(all === "yes");
      return;
    }
    const sources = remoteScreens(voiceSnapshot);
    const sid = button.dataset.voiceWatch ?? button.dataset.voiceUnwatch ?? button.dataset.voiceWatchRow;
    const source = sources.find(p => p.sessionId === sid);
    const watch = button.dataset.voiceWatchRow ? source?.watchingScreen === false : !!button.dataset.voiceWatch;
    if (!source || (source.watchingScreen !== false) === watch) return;
    button.closest<HTMLElement>(".voice-presenters")?.hidePopover();
    // The first deliberate choice stays prominent when another share starts.
    // Never steal focus from an existing selection, pin or PiP.
    if (watch && !getPinnedSession() && sources.every(p => p.watchingScreen === false)) selectStream(source.sessionId);
    if (!watch) stopWatchingScreen(source.sessionId);
    uiContext.voiceMgr.setScreenSubscription(source.sessionId, watch);
  }, "voice-screen-subscriptions");
}
