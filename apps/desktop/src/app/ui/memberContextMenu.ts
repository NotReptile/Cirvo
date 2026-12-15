import { roleDisplayName } from "../roleName";
import { participantVolumes } from "../../call/participantVolumes";
import { t } from "../i18n";
import { icon } from "../icons";
import { uiContext } from "../state";
import type { MemberMenuState } from "../types";
import { escapeHtml } from "../util/html";
import { canChannel, canWorkspace } from "./capabilities";
import { describePeer } from "./callView";
import { isDeafened } from "./loaders";
import { findVoiceTarget, moveDestinations, protectsWorkspaceOwner, voiceMoveKind } from "./voiceParticipantActions";
import { assignableRolesFor } from "./workspaceRoles";
import "../../member-context-menu.css";

function canActOnRole(userId: string, workspaceId: string): boolean {
  const { state } = uiContext;
  const actor = state.me?.id;
  const workspace = state.workspaces.find(item => item.id === workspaceId);
  if (actor === workspace?.ownerId || workspace?.role === "owner") return true;
  const rank = (id: string, primary?: string) => {
    const assigned = state.wsRoles.filter(role => role.memberUserIds.includes(id));
    if (assigned.length) return Math.max(...assigned.map(role => role.position));
    return state.wsRoles.find(role => role.system && role.code === primary)?.position;
  };
  if (!actor) return false;
  const actorRank = rank(actor, workspace?.role);
  const targetRank = rank(userId, state.members.find(member => member.userId === userId)?.role);
  return actorRank === undefined || targetRank === undefined || actorRank > targetRank;
}

export function memberContext(menu: MemberMenuState) {
  const { state } = uiContext;
  if (state.selectedWorkspaceId !== menu.workspaceId) return null;
  const member = state.members.find(row => row.userId === menu.userId);
  const voice = findVoiceTarget(menu.userId, menu.voice);
  const participant = voice?.participant;
  const bot = participant?.bot ?? member?.bot;
  const self = menu.userId === state.me?.id;
  const selfVoice = self && !!participant && participant.sessionId === state.voiceSnapshot?.selfSessionId;
  if (!member && !voice && !self) return null;
  const protectedTarget = self || protectsWorkspaceOwner(menu.userId, menu.workspaceId);
  const canModerateTarget = !protectedTarget && (bot === "music" || canActOnRole(menu.userId, menu.workspaceId));
  const canMute = (self || canModerateTarget) && !bot && canWorkspace("voice.mute_members", menu.workspaceId);
  const canDeafen = (self || canModerateTarget) && !bot && canWorkspace("voice.deafen_members", menu.workspaceId);
  const canDisconnect = canModerateTarget && !!participant?.membershipId &&
    (!bot || bot === "music") && canWorkspace("voice.disconnect_members", menu.workspaceId);
  const roles = member && !self && !bot ? assignableRolesFor(menu.userId, menu.workspaceId) : [];
  const selected = state.channels.find(channel => channel.id === state.selectedChannelId);
  const mention = !self && !bot && selected && !state.dmMode && !selected.archivedAt &&
    (selected.kind === "text" || selected.kind === "thread") &&
    canChannel("message.write", selected.id) && canChannel("message.mention", selected.id)
    ? member?.username || participant?.username : undefined;
  const destinations = voice && voiceMoveKind(voice.participant, selfVoice, menu.workspaceId)
    ? moveDestinations(voice.channel) : [];
  const knownModeration = menu.moderation && menu.moderation.revision >= (participant?.revision ?? -1)
    ? menu.moderation
    : participant?.serverMuted !== undefined && participant.serverDeafened !== undefined ? participant : null;
  return { member, voice, participant, bot, self, selfVoice, mention, canMute, canDeafen, canDisconnect, roles, destinations, knownModeration };
}

function item(action: string, label: string, extra = "", variant = ""): string {
  return `<button type="button" class="channel-menu-item${variant}" role="menuitem" data-member-action="${action}" ${extra}>${escapeHtml(label)}</button>`;
}

function checkItem(action: string, label: string, checked: boolean, extra = ""): string {
  return `<button type="button" class="channel-menu-item member-context-check" role="menuitemcheckbox" aria-checked="${checked}" data-member-action="${action}" ${extra}><span class="member-context-marker" aria-hidden="true">${checked ? "✓" : ""}</span>${escapeHtml(label)}</button>`;
}

function submenuButton(which: "roles" | "move", expanded: boolean): string {
  const label = which === "roles" ? t("modal.roles") : t("menu.voice.move");
  return `<button type="button" id="member-menu-${which}" class="channel-menu-item member-submenu-button" role="menuitem" aria-haspopup="menu" aria-expanded="${expanded}"${expanded ? ' aria-controls="member-context-flyout"' : ""} data-member-action="submenu" data-member-submenu="${which}">${escapeHtml(label)}${icon("chevron-down", { size: 15 })}</button>`;
}

function volume(userId: string, kind: "voice" | "screen" | "music"): string {
  const label = escapeHtml(t(`volume.${kind}`));
  const value = Math.round(participantVolumes.get(userId, kind) * 100);
  return `<div class="voice-volume-group">
    <div class="voice-volume-row"><span class="voice-volume-label">${label}</span><span class="voice-volume-value">${value}%</span></div>
    <input type="range" min="0" max="${kind === "music" ? 100 : 200}" step="1" value="${value}" class="voice-volume-slider" data-member-volume="${kind}" aria-label="${label}" />
  </div>`;
}

export function renderMemberContextMenu(): string {
  const menu = uiContext.state.memberMenu;
  if (!menu) return "";
  const context = memberContext(menu);
  if (!context) return "";
  const { member, voice, participant, bot, self, selfVoice, mention, canMute, canDeafen, canDisconnect,
    roles, destinations, knownModeration } = context;
  const name = member?.displayName || participant?.displayName || member?.username ||
    participant?.username || describePeer(menu.userId);
  const isLocallyMuted = participantVolumes.isMuted(menu.userId);
  const snapshot = uiContext.state.voiceSnapshot;
  const activity = menu.busy ? "disabled" : "";
  const disabled = menu.busy || menu.loadingModeration || !knownModeration ? "disabled" : "";

  const submenu = menu.submenu === "roles" && roles.length ? "roles" :
    menu.submenu === "move" && destinations.length ? "move" : undefined;
  const submenuItems = submenu === "roles"
    ? roles.map(role => {
      const primary = member?.role === role.code;
      const checked = primary || role.memberUserIds.includes(menu.userId);
      return checkItem("toggle-role", roleDisplayName(role), checked,
        `data-role-id="${escapeHtml(role.id)}" ${primary || menu.busy ? "disabled" : ""}${primary ? ` data-tooltip="${escapeHtml(t("menu.primary_role_hint"))}"` : ""}`);
    }).join("")
    : submenu === "move" ? destinations.map(channel =>
      item("move", channel.name, `data-destination-id="${escapeHtml(channel.id)}" ${activity}`),
    ).join("") : "";
  const profile = !bot || bot === "assistant" || bot === "music" ? item("profile", t("menu.profile")) : "";
  let contents = profile + (self || bot ? "" : item("dm", t("menu.dm")) + item("call", t("menu.call")));
  if (mention) contents += item("mention", t("menu.mention"));
  if (!bot) contents += item("copy-id", t("menu.copyid"));
  if (voice && !self) {
    contents += (menu.screenOnly ? "" : volume(menu.userId, bot === "music" ? "music" : "voice")) +
      (menu.screenOnly || participant?.screenSharing ? volume(menu.userId, "screen") : "") +
      checkItem("local-mute", t(isLocallyMuted ? "menu.voice.unlocalMute" : "menu.voice.localMute"), isLocallyMuted) +
      item("reset-volume", t("volume.reset"));
  }
  if (selfVoice) {
    const deafened = isDeafened();
    const muted = !!snapshot?.muted;
    contents += checkItem("self-mute", t(muted ? "voice.unmute" : "voice.mute"), muted, deafened ? "disabled" : "") +
      checkItem("self-deafen", t(deafened ? "voice.undeafen" : "voice.deafen"), deafened);
    contents += item("self-leave", t("voice.leave"), activity);
  }
  if (roles.length) contents += submenuButton("roles", submenu === "roles");
  if (destinations.length) contents += submenuButton("move", submenu === "move");
  if (canMute || canDeafen || canDisconnect) {
    contents += `<div class="channel-menu-subheader">${escapeHtml(t("menu.voice.moderation"))}</div>`;
    if (canMute) contents += checkItem("server-mute", t(knownModeration?.serverMuted ? "menu.voice.serverUnmute" : "menu.voice.serverMute"), !!knownModeration?.serverMuted, disabled);
    if (canDeafen) contents += checkItem("server-deafen", t(knownModeration?.serverDeafened ? "menu.voice.serverUndeafen" : "menu.voice.serverDeafen"), !!knownModeration?.serverDeafened, disabled);
    if (canDisconnect) contents += item("disconnect", t("menu.voice.disconnect"), activity, " danger");
  }
  return `
    <div class="channel-menu-backdrop" data-member-menu-close></div>
    <div id="member-context-main" class="voice-volume-menu member-context-menu" style="--menu-x:${menu.x}px;--menu-y:${menu.y}px" role="menu" aria-label="${escapeHtml(name)}" tabindex="-1">
      <div class="channel-menu-header">${escapeHtml(name)}</div>
      ${contents}
    </div>
    ${submenu ? `<div id="member-context-flyout" class="voice-volume-menu member-context-submenu" role="menu" aria-labelledby="member-menu-${submenu}" tabindex="-1">
      <div class="member-context-submenu-items">${submenuItems}</div>
    </div>` : ""}
  `;
}

export function positionMemberSubmenu(parent: HTMLElement, flyout: HTMLElement, trigger: HTMLElement): void {
  const margin = 8;
  const gap = 4;
  const viewportWidth = document.documentElement.clientWidth;
  const viewportHeight = window.innerHeight;
  parent.style.removeProperty("--cascade-offset");
  const panel = parent.getBoundingClientRect();
  const anchor = trigger.getBoundingClientRect();
  const child = flyout.getBoundingClientRect();
  const rightSpace = viewportWidth - margin - panel.right - gap;
  const leftSpace = panel.left - margin - gap;
  const opensRight = rightSpace >= child.width || (leftSpace < child.width && rightSpace >= leftSpace);
  const offset = opensRight ? Math.min(0, rightSpace - child.width) : Math.max(0, child.width - leftSpace);
  parent.style.setProperty("--cascade-offset", `${offset}px`);
  const x = opensRight ? panel.right + offset + gap : panel.left + offset - gap - child.width;
  const y = Math.max(margin, Math.min(anchor.top, viewportHeight - margin - child.height));
  flyout.style.left = `${x}px`;
  flyout.style.top = `${y}px`;
  flyout.dataset.side = opensRight ? "right" : "left";
  trigger.dataset.side = flyout.dataset.side;
}
