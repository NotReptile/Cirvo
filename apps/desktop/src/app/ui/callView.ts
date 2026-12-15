import { t } from "../i18n";
import { renderScreenQualitySelect } from "./screenQuality";
import { previewNotice } from "./localPreview";
import { isCallSpeaking } from "./speaking";
import { getAppearance } from "../appearance";
import { icon } from "../icons";
import { roleDisplayName } from "../roleName";
import { uiContext } from "../state";
import type { AuditDescription, AuditEntry, CallCardStyle, Me } from "../types";
import { collectionById } from "../profileCollections";

import { escapeHtml } from "../util/html";
import { isDeafened } from "./loaders";
import { resolveAuthorAppearance } from "./profileAppearance";
import { dmsByPeer, membersById } from "./indexes";
import { getUserColor, renderAvatar, resolvePeerAvatarMediaId } from "./shell";

export function voiceCardBackdrop(userId: string | null, fullCard = true): string {
  if (!userId) return "";
  const me = uiContext.state.me;
  const member = membersById().get(userId);
  const peer = dmsByPeer().get(userId)?.peer;
  const profile = me?.id === userId ? me : (uiContext.state.dmMode ? peer ?? member : member ?? peer)
    ?? uiContext.peerProfileCache.get(userId);
  return profile ? callCardBackground(profile, fullCard) : "";
}

export function callCardMode(style: CallCardStyle): string {
  const id = style.callCard;
  if (typeof id !== "string") return "glass";
  if (id === "custom" && style.callCardMediaId) return id;
  if (id && (id === "banner" || id === "profile" || collectionById(id))) return id;
  return parseGradient(id) ? "colors" : "glass";
}

// Shared by preview, channel and direct call. Never render remote CSS or an
// arbitrary URL. Room previews and large galleries use only the palette.
export function callCardBackground(
  profile: CallCardStyle & Pick<Me, "profileTheme" | "nameGradient" | "bannerColor" | "bannerMediaId">,
  fullCard = true,
  localImage = false,
): string {
  const mode = localImage && (profile.callCard === "custom" || profile.callCard === "banner")
    ? profile.callCard : callCardMode(profile);
  if (mode === "glass") return "";
  const media = mode === "custom" ? profile.callCardMediaId : mode === "banner" ? profile.bannerMediaId : "";
  const image = fullCard && (localImage || (media && /^[a-zA-Z0-9_-]+$/.test(media)));
  const banner = image ? `<span class="voice-card-banner"${localImage ? "" : ` data-banner-media="${media}"`}></span>` : "";
  const tint = profile.bannerColor && /^#[a-f0-9]{6}$/i.test(profile.bannerColor) ? profile.bannerColor : "";
  const colors = collectionById(mode)?.palette ?? parseGradient(profile.callCard) ??
    (mode === "banner" && tint ? [tint, tint] : parseGradient(profile.profileTheme) ?? parseGradient(profile.nameGradient));
  const palette = colors ? `--card-start:${colors[0]};--card-end:${colors[1]}` : tint ? `--card-start:${tint}` : "";
  return `<span class="voice-card-wash" data-call-card="${mode}" aria-hidden="true" style="${palette}">${banner}</span>`;
}

// Both the stage and self strip read the same manager snapshot.
export function renderActiveCallAudioControls(): string {
  const snap = uiContext.state.callSnapshot;
  if (!snap || snap.state !== "active") return "";
  const deafened = isDeafened();
  const muted = snap.muted || deafened;
  return `
    ${callIconButton("call-mute", muted ? "mic-off" : "mic", muted ? t("voice.unmute") : t("voice.mute"), muted ? "danger" : "", deafened, muted)}
    ${callIconButton("call-deafen", deafened ? "headphones-off" : "headphones", deafened ? t("voice.undeafen") : t("voice.deafen"), deafened ? "danger" : "", false, deafened)}
  `;
}

export function renderCallOverlay(): string {
  const snap = uiContext.state.callSnapshot;
  if (!snap) return "";
  const peerName = describePeer(snap.peerUserId);
  const avatarHtml = renderAvatar({
    avatarMediaId: resolvePeerAvatarMediaId(snap.peerUserId),
    decoration: snap.peerUserId ? resolveAuthorAppearance(snap.peerUserId).avatarDecoration : undefined,
    fallbackText: peerName,
    sizePx: 36,
    className: "call-bar-avatar-pic",
  });
  const duration = snap.startedAt
    ? formatDuration(Date.now() - snap.startedAt)
    : "";

  // Incoming/outgoing/connecting/ended — компактная карточка справа снизу.
  // Active — full-width bar вдоль нижней грани с tiles над ним.
  if (snap.state === "active") {
    const remoteSpeaking = isCallSpeaking("remote") ? " speaking" : "";
    return `
      <div class="call-video-overlay" role="dialog" aria-label="${t("call.active")}">
        <div class="call-video-stack">
          <div class="call-video-tile remote${remoteSpeaking}">
            <video data-call-remote="1" autoplay playsinline muted></video>
          </div>
          <div class="call-video-tile self${isCallSpeaking("self") ? " speaking" : ""}">
            <video data-call-self="1" autoplay playsinline muted></video>
            ${snap.screenSharing ? previewNotice() : ""}
          </div>
        </div>
      </div>
      <div class="call-bar" role="region" aria-label="${t("call.active")}">
        <div class="call-bar-info${remoteSpeaking}"${snap.screenSharing ? " data-still-card" : ""}>
          ${voiceCardBackdrop(snap.peerUserId)}
          ${avatarHtml}
          <div class="call-bar-name">
            <button class="call-bar-title ghost" data-profile-user="${escapeHtml(snap.peerUserId)}">${escapeHtml(peerName)}</button>
            <div class="call-bar-meta">
              <span class="call-bar-timer" id="call-timer">${escapeHtml(duration)}</span>
              ${snap.recovering ? `<span role="status">${t("voice.reconnecting")}</span>` : ""}
              ${snap.via ? `<span class="call-via ${snap.via}" data-tooltip="${snap.via === "relay" ? t("call.relayHint") : t("call.directHint")}">${snap.via === "relay" ? t("call.relay") : t("call.direct")}</span>` : ""}
            </div>
          </div>
        </div>
        <div class="call-bar-actions">
          ${renderActiveCallAudioControls()}
          ${callIconButton("call-camera", snap.cameraOn ? "camera-off" : "camera", snap.cameraOn ? t("voice.cam.off") : t("voice.cam.on"), snap.cameraOn ? "active" : "", snap.screenSharing, snap.cameraOn)}
          ${callIconButton("call-screen", snap.screenSharing ? "screen-off" : "screen", snap.screenSharing ? t("voice.screen.stop") : t("voice.screen.start"), snap.screenSharing ? "active" : "", false, snap.screenSharing)}
          ${renderScreenQualitySelect()}
          ${callIconButton("call-hangup", "phone-off", t("call.end"), "hangup")}
        </div>
      </div>
    `;
  }

  let title = "";
  let extra = "";
  let footer = "";
  switch (snap.state) {
    case "incoming":
      title = t("call.incoming");
      extra = `${t("call.from")} <b>${escapeHtml(peerName)}</b>`;
      footer = `
        <button class="call-accept" id="call-accept">${icon("phone-incoming")} ${t("friends.accept")}</button>
        <button class="call-reject" id="call-reject">${icon("phone-off")} ${t("friends.decline")}</button>
      `;
      break;
    case "outgoing":
      title = t("call.ringing");
      extra = escapeHtml(peerName);
      footer = `<button class="call-reject" id="call-hangup">${icon("phone-off")} ${t("call.cancel")}</button>`;
      break;
    case "connecting":
      title = t("call.connecting");
      extra = escapeHtml(peerName);
      footer = `<button class="call-reject" id="call-hangup">${icon("phone-off")} ${t("call.end")}</button>`;
      break;
    case "ended":
      title = t("call.ended");
      extra = snap.endedReason ? escapeHtml(snap.endedReason) : "";
      footer = "";
      break;
  }
  return `
    <div class="call-overlay" role="dialog" aria-labelledby="call-status-label">
      <div class="call-card">
        ${voiceCardBackdrop(snap.peerUserId)}
        <div class="call-card-body">
          ${avatarHtml}
          <div>
            <div class="call-status" id="call-status-label">${escapeHtml(title)}</div>
            <div class="call-card-extra">${extra}</div>
          </div>
        </div>
        ${footer ? `<div class="call-footer">${footer}</div>` : ""}
      </div>
    </div>
  `;
}

export function callIconButton(
  id: string,
  iconName: Parameters<typeof icon>[0],
  title: string,
  mod = "",
  disabled = false,
  pressed?: boolean,
): string {
  const identity = id.startsWith("voice-")
    ? `data-voice-action="${id.slice(6)}"`
    : id === "call-mute" || id === "call-deafen"
      ? `data-call-action="${id.slice(5)}"`
      : `id="${id}"`;
  return `<button ${identity} class="call-icon-btn ${mod}" data-tooltip="${escapeHtml(title)}" aria-label="${escapeHtml(title)}" ${pressed === undefined ? "" : `aria-pressed="${pressed}"`} ${disabled ? "disabled" : ""}>${icon(iconName, { size: 20 })}</button>`;
}

export function describeAuditEntry(e: AuditEntry): AuditDescription {
  const info = uiContext.AUDIT_ACTION_INFO[e.action];
  const actor = e.actorId ? describePeer(e.actorId) : t("audit.system");

  let target = "";
  switch (e.targetType) {
    case "user": {
      target = describePeer(e.targetId);
      break;
    }
    case "channel":
    case "channel_member": {
      const ch = uiContext.state.channels.find((c) => c.id === e.targetId);
      target = ch ? `#${ch.name}` : t("audit.unavailableChannel");
      break;
    }
    case "workspace": {
      const ws = uiContext.state.workspaces.find((w) => w.id === e.targetId);
      target = ws ? ws.name : t("audit.serverTarget");
      break;
    }
    case "message":
      target = "";
      break;
    case "role": {
      const role = uiContext.state.wsRoles.find((item) => item.id === e.targetId);
      target = role ? roleDisplayName(role) : "";
      break;
    }
    case "category":
      target = uiContext.state.categories.find((category) => category.id === e.targetId)?.name ?? "";
      break;
    case "invite":
      target = "";
      break;
    case "server_settings":
    case "server":
      target = "";
      break;
    default:
      target = "";
  }

  const channel = e.channelId && uiContext.state.channels.find(c => c.id === e.channelId);
  if (channel) target = [target, t("audit.in", { channel: channel.name })].filter(Boolean).join(" ");
  if (info) {
    return { icon: info.icon, actor, verb: t(info.labelKey), target, raw: false };
  }
  return { icon: "•", actor, verb: e.action, target, raw: true };
}

// Wave 7: "#rrggbb,#rrggbb" → пара цветов либо null (битый/пустой формат).
export function parseGradient(
  raw: string | undefined | null,
): [string, string] | null {
  if (!raw) return null;
  const m = /^(#[0-9a-fA-F]{6}),(#[0-9a-fA-F]{6})$/.exec(raw.trim());
  return m ? [m[1], m[2]] : null;
}

// Wave 7 (I.18): inline-style градиентного текста для имени. Пусто если
// градиент не задан.
export function nameGradientStyle(raw: string | undefined | null): string {
  const g = parseGradient(raw);
  if (!g) return "";
  return ` data-name-gradient style="--name-a:${g[0]};--name-b:${g[1]};background:linear-gradient(90deg,var(--name-ink-a,var(--name-a)),var(--name-ink-b,var(--name-b)));-webkit-background-clip:text;background-clip:text;color:transparent;"`;
}

// Wave 7 (I.19): эмодзи-бейдж после имени, label — в tooltip.
export function badgeHtml(emoji?: string, label?: string): string {
  if (!emoji) return "";
  return `<span class="profile-badge"${label ? ` data-tooltip="${escapeHtml(label)}"` : ""}>${escapeHtml(emoji)}</span>`;
}

// Возвращает inline-style для имени участника: градиент профиля (I.18,
// высший приоритет — это личная кастомизация), иначе role-цвет
// (union-резолвер по всем ролям юзера, см. getUserColor / Wave 5).
// Иначе пустая строка — наследует дефолтный --text.
export function authorColorStyle(
  userId: string,
  appearance = resolveAuthorAppearance(userId),
): string {
  const grad = nameGradientStyle(appearance.nameGradient);
  if (grad) return grad;
  // I.5: цвета ролей можно выключить в Settings → Внешний вид.
  if (uiContext.state.dmMode || !getAppearance().roleColors) return "";
  const color = getUserColor(userId, appearance.role);
  return color && /^#[\da-f]{6}$/i.test(color)
    ? ` data-role-ink style="--role-ink:${color};color:var(--visible-ink,var(--role-ink));"`
    : "";
}

// Бейдж участника по userId (для чата/сайдбара).
export function authorBadge(
  userId: string,
  appearance = resolveAuthorAppearance(userId),
): string {
  return badgeHtml(appearance.badgeEmoji, appearance.badgeLabel);
}

export function describePeer(userId: string | null): string {
  if (!userId) return "—";
  const appearance = resolveAuthorAppearance(userId);
  return appearance.displayName || appearance.username || t("profile.role.member");
}

export function formatDuration(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const mm = String(Math.floor(total / 60)).padStart(2, "0");
  const ss = String(total % 60).padStart(2, "0");
  return `${mm}:${ss}`;
}

export function syncCallTimer(): void {
  if (uiContext.callTimerInterval) {
    clearInterval(uiContext.callTimerInterval);
    uiContext.callTimerInterval = null;
  }
  const snap = uiContext.state.callSnapshot;
  if (!snap || snap.state !== "active" || !snap.startedAt) return;
  const startedAt = snap.startedAt;
  const tick = () => {
    const el = uiContext.rootEl.querySelector<HTMLElement>("#call-timer");
    if (!el) {
      if (uiContext.callTimerInterval) {
        clearInterval(uiContext.callTimerInterval);
        uiContext.callTimerInterval = null;
      }
      return;
    }
    el.textContent = formatDuration(Date.now() - startedAt);
  };
  tick();
  uiContext.callTimerInterval = setInterval(tick, 1000);
}
