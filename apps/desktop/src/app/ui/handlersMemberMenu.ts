import { participantVolumes } from "../../call/participantVolumes";
import { readVoiceModeration } from "../../call/voiceModeration";
import { confirmDialog } from "../dialogs";
import { bindEvent, delegate, positionSubmenu } from "../dom";
import { describeError } from "../errors";
import { t } from "../i18n";
import { requestRender as render } from "../runtime";
import { uiContext } from "../state";
import { announceAction } from "./helpers";
import type { MemberMenuState } from "../types";
import { insertMention } from "./composer";
import { applyPttModeToActiveSessions, manualToggleMute, openDMWith, sendProfileMessage, toggleDeafen } from "./loaders";
import { memberContext } from "./memberContextMenu";
import { openUserProfile } from "./profile";
import { disconnectVoiceTarget, moveVoiceTarget } from "./voiceParticipantActions";
import { applyVoiceModerationToPeek } from "./voicePeeks";
import { syncRemoteAudio } from "./voiceView";
import { assignableRolesFor } from "./workspaceRoles";

const profileDrafts = new Map<string, {body: string; id: string; pending?: boolean; sent?: boolean; error?: string}>();

const memberAnchors = ".member-sidebar-item[data-member-user], #open-self-profile, [data-voice-channel][data-voice-user]";
const mainSelector = "#member-context-main";
const flyoutSelector = "#member-context-flyout";
const triggerSelector = "[data-member-submenu]";
const focusableItems = 'button[role^="menuitem"]:not(:disabled), input[type="range"]:not(:disabled)';
let opener: HTMLElement | null = null;
let submenuHoverTimer: ReturnType<typeof setTimeout> | null = null;

function focusMenu(selector = focusableItems, flyout = false): void {
  const menu = uiContext.rootEl.querySelector<HTMLElement>(flyout ? flyoutSelector : mainSelector);
  (menu?.querySelector<HTMLElement>(selector) ?? menu?.querySelector<HTMLElement>(focusableItems) ?? menu)?.focus();
}

function cancelSubmenuTimer(): void {
  if (submenuHoverTimer) clearTimeout(submenuHoverTimer);
  submenuHoverTimer = null;
}

function closeMenu(restoreFocus: boolean): void {
  cancelSubmenuTimer();
  uiContext.state.memberMenu = null;
  const previous = opener;
  opener = null;
  render();
  if (restoreFocus && previous?.isConnected) previous.focus();
}

function moderationPath(menu: MemberMenuState): string {
  return `/api/v1/workspaces/${encodeURIComponent(menu.workspaceId)}/members/${encodeURIComponent(menu.userId)}/voice`;
}

function openMenu(event: MouseEvent | KeyboardEvent, anchor: HTMLElement): void {
  const { state } = uiContext;
  const userId = anchor.dataset.memberUser || anchor.dataset.voiceUser ||
    (anchor.id === "open-self-profile" ? state.me?.id : null);
  if (!userId || !state.selectedWorkspaceId) return;
  const channelId = anchor.dataset.voiceChannel;
  const sessionId = anchor.dataset.voiceInlineSession || anchor.dataset.voiceTile || anchor.dataset.voiceStream;
  const rect = anchor.getBoundingClientRect();
  const keyboard = event instanceof KeyboardEvent || (!event.clientX && !event.clientY);
  const menu: MemberMenuState = {
    userId, workspaceId: state.selectedWorkspaceId,
    voice: channelId && sessionId ? { channelId, sessionId } : undefined,
    screenOnly: !!anchor.dataset.voiceStream,
    x: Math.max(8, keyboard ? rect.left : event.clientX),
    y: Math.max(8, keyboard ? rect.bottom : event.clientY),
  };
  const context = memberContext(menu);
  if (!context) return;
  cancelSubmenuTimer();
  if (menu.voice) menu.voice.membershipId = context.participant?.membershipId;
  event.preventDefault();
  event.stopPropagation();
  opener = anchor.matches("button, [tabindex]") ? anchor :
    anchor.querySelector<HTMLElement>("button, [tabindex]");
  state.voiceVolumeMenu = null;
  state.memberMenu = menu;
  menu.loadingModeration = (context.canMute || context.canDeafen) && !context.knownModeration;
  render();
  focusMenu();
  if (!menu.loadingModeration) return;
  const client = uiContext.httpClient;
  void client.get<unknown>(moderationPath(menu)).then(value => {
    if (uiContext.httpClient !== client || state.memberMenu !== menu) return;
    const moderation = readVoiceModeration(value);
    if (moderation?.workspaceId === menu.workspaceId && moderation.userId === menu.userId &&
        moderation.revision > (menu.moderation?.revision ?? -1)) menu.moderation = moderation;
  }).catch(error => {
    if (state.memberMenu === menu) state.status = describeError(error);
  }).finally(() => {
    if (state.memberMenu !== menu) return;
    menu.loadingModeration = false;
    render();
  });
}

function setSubmenu(menu: MemberMenuState, submenu: MemberMenuState["submenu"], keyboard: boolean): void {
  cancelSubmenuTimer();
  const previous = menu.submenu;
  const focusInFlyout = !!document.activeElement?.closest(flyoutSelector);
  if (previous !== submenu) {
    menu.submenu = submenu;
    render();
  }
  if (submenu && (keyboard || focusInFlyout)) focusMenu(focusableItems, true);
  if (!submenu && previous && (keyboard || focusInFlyout)) focusMenu(`[data-member-submenu="${previous}"]`);
}

export function attachMemberMenuRegion(): void {
  const { rootEl, state } = uiContext;
  const parent = rootEl.querySelector<HTMLElement>(mainSelector);
  const relayout = () => {
    const menu = state.memberMenu;
    const flyout = rootEl.querySelector<HTMLElement>(flyoutSelector);
    const trigger = parent?.querySelector<HTMLElement>(`${triggerSelector}[aria-expanded="true"]`);
    if (!menu || !parent || !flyout || !trigger) return;
    const parentBox = parent.getBoundingClientRect();
    const triggerBox = trigger.getBoundingClientRect();
    if (triggerBox.bottom <= parentBox.top || triggerBox.top >= parentBox.bottom) {
      setSubmenu(menu, undefined, false);
      return;
    }
    positionSubmenu(parent, flyout, trigger);
  };
  relayout();
  bindEvent(window, "resize", relayout, "member-context-menu-resize");
  if (parent) bindEvent(parent, "scroll", relayout, "member-context-menu-scroll");

  delegate<HTMLElement, "contextmenu">(rootEl, memberAnchors, "contextmenu", openMenu, "member-context-open");
  delegate<HTMLElement, "keydown">(rootEl, memberAnchors, "keydown", (event, anchor) => {
    if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) openMenu(event, anchor);
  }, "member-context-open-key");
  delegate<HTMLElement, "click">(rootEl, "[data-member-menu-close]", "click", () => closeMenu(true), "member-context-close");
  delegate<HTMLElement, "pointerover">(rootEl, triggerSelector, "pointerover", (event, item) => {
    const menu = state.memberMenu;
    const submenu = item.dataset.memberSubmenu;
    if (!menu || menu.busy || event.pointerType !== "mouse" ||
        (event.relatedTarget instanceof Node && item.contains(event.relatedTarget)) ||
        (submenu !== "roles" && submenu !== "move")) return;
    cancelSubmenuTimer();
    if (menu.submenu === submenu) return;
    submenuHoverTimer = setTimeout(() => {
      submenuHoverTimer = null;
      if (state.memberMenu === menu && item.isConnected && !menu.busy) setSubmenu(menu, submenu, false);
    }, 180);
  }, "member-context-hover-open");
  delegate<HTMLElement, "pointerover">(rootEl, flyoutSelector, "pointerover", cancelSubmenuTimer, "member-context-flyout-enter");
  delegate<HTMLElement, "pointerout">(rootEl, `${triggerSelector}, ${flyoutSelector}`, "pointerout", (event, item) => {
    const menu = state.memberMenu;
    const next = event.relatedTarget;
    if (!menu || event.pointerType !== "mouse" || (next instanceof Node && item.contains(next))) return;
    cancelSubmenuTimer();
    if (!menu.submenu) return;
    if (next instanceof Element &&
        next.closest(`${flyoutSelector}, [data-member-submenu="${menu.submenu}"]`)) return;
    submenuHoverTimer = setTimeout(() => {
      submenuHoverTimer = null;
      if (state.memberMenu === menu && !menu.busy) setSubmenu(menu, undefined, false);
    }, 260);
  }, "member-context-hover-leave");
  delegate<HTMLElement, "keydown">(rootEl, `${mainSelector}, ${flyoutSelector}`, "keydown", (event, element) => {
    const menu = state.memberMenu;
    if (!menu) return;
    const active = event.target as HTMLElement;
    if (event.key === "Escape" || (menu.submenu && event.key === "ArrowLeft" && active.tagName !== "INPUT")) {
      event.preventDefault();
      event.stopPropagation();
      if (menu.submenu) setSubmenu(menu, undefined, true);
      else closeMenu(true);
    } else if (event.key === "ArrowRight" && active.dataset.memberSubmenu) {
      event.preventDefault();
      active.click();
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp" || event.key === "Home" || event.key === "End") {
      if (active.tagName === "INPUT" && (event.key === "Home" || event.key === "End")) return;
      event.preventDefault();
      event.stopPropagation();
      const items = [...element.querySelectorAll<HTMLElement>(focusableItems)];
      if (!items.length) return;
      const current = items.indexOf(active);
      const direction = event.key === "ArrowUp" ? -1 : 1;
      const index = event.key === "Home" ? 0 : event.key === "End" || (current < 0 && direction < 0) ? items.length - 1 :
        (current + direction + items.length) % items.length;
      items[index]?.focus();
    } else if (event.key === "Tab") {
      closeMenu(true);
    }
  }, "member-context-menu-keys");
  delegate<HTMLInputElement, "input">(rootEl, "[data-member-volume]", "input", (_event, slider) => {
    const { memberMenu } = state;
    const kind = slider.dataset.memberVolume;
    if (!memberMenu || (kind !== "voice" && kind !== "screen" && kind !== "music")) return;
    const value = Number(slider.value);
    participantVolumes.set(memberMenu.userId, kind, value / 100);
    const label = slider.closest(".voice-volume-group")?.querySelector(".voice-volume-value");
    if (label) label.textContent = `${value}%`;
    syncRemoteAudio();
  }, "member-context-volume");
  delegate<HTMLButtonElement, "click">(
    rootEl,
    "[data-member-action]",
    "click",
    async (_event, btn) => {
      const action = btn.dataset.memberAction;
      const menu = state.memberMenu;
      if (!action || !menu || menu.busy) return;
      const context = memberContext(menu);
      if (!context) return;
      const { userId, workspaceId } = menu;
      if (action === "profile") {
        const anchor = opener ?? undefined;
        closeMenu(false);
        openUserProfile(userId, anchor);
        return;
      }
      if (action === "dm") {
        if (context.bot || context.self) return;
        closeMenu(false);
        void openDMWith({ userId });
        return;
      }
      if (action === "call") {
        if (context.bot || context.self) return;
        closeMenu(false);
        try {
          await uiContext.callMgr.placeCall(userId);
          applyPttModeToActiveSessions();
        } catch (err) {
          uiContext.state.status = describeError(err);
          render();
        }
        return;
      }
      if (action === "copy-id") {
        closeMenu(true);
        try {
          await navigator.clipboard.writeText(userId);
          announceAction(t("profile.memberIdCopied"));
        } catch {
          uiContext.state.status = t("profile.copyFailed");
        }
        render();
        return;
      }
      if (action === "mention" && context.mention) {
        closeMenu(false);
        const input = rootEl.querySelector<HTMLTextAreaElement>('#send-form textarea[name="body"]:not(:disabled)');
        if (input) insertMention(input, context.mention);
        return;
      }
      if (action === "submenu") {
        const submenu = btn.dataset.memberSubmenu;
        if (submenu === "roles" || submenu === "move") setSubmenu(menu, submenu, true);
        return;
      }
      if (action === "local-mute" || action === "reset-volume") {
        if (context.self || !context.voice) return;
        if (action === "local-mute") participantVolumes.setMuted(userId, !participantVolumes.isMuted(userId));
        else if (menu.screenOnly) participantVolumes.set(userId, "screen", 1);
        else participantVolumes.reset(userId);
        syncRemoteAudio();
        render();
        focusMenu(`[data-member-action="${action}"]`);
        return;
      }
      if (action === "self-mute" || action === "self-deafen") {
        if (!context.selfVoice) return;
        if (action === "self-mute") manualToggleMute();
        else toggleDeafen();
        render();
        focusMenu(`[data-member-action="${action}"]:not(:disabled)`);
        return;
      }
      const { voice, participant, knownModeration } = context;
      const client = uiContext.httpClient;
      const sessionId = client.getTokens()?.sessionId;
      const current = () => state.memberMenu === menu && state.selectedWorkspaceId === workspaceId &&
        uiContext.httpClient === client && client.getTokens()?.sessionId === sessionId;
      menu.busy = true;
      render();
      try {
        if (action === "toggle-role") {
          const role = context.roles.find(item => item.id === btn.dataset.roleId);
          if (!role || role.code === context.member?.role) return;
          const path = `/api/v1/workspaces/${workspaceId}/roles/${role.id}/members/${userId}`;
          const assigned = role.memberUserIds.includes(userId);
          if (assigned) await client.del(path);
          else await client.post(path);
          if (state.selectedWorkspaceId !== workspaceId || uiContext.httpClient !== client) return;
          state.wsRoles = state.wsRoles.map(item => item.id !== role.id ? item : {
            ...item, memberUserIds: assigned ? item.memberUserIds.filter(id => id !== userId) :
              [...new Set([...item.memberUserIds, userId])],
          });
          uiContext.userColorCache = null;
        } else if (action === "move") {
          const channelId = btn.dataset.destinationId;
          if (!voice || !channelId || !context.destinations.some(channel => channel.id === channelId)) return;
          await moveVoiceTarget(userId, { channelId: voice.channel.id, sessionId: voice.participant.sessionId,
            membershipId: voice.participant.membershipId }, channelId);
          if (state.memberMenu === menu) closeMenu(true);
        } else if (action === "disconnect" && context.canDisconnect && voice && participant?.membershipId) {
          await disconnectVoiceTarget(voice.channel, participant);
          if (state.memberMenu === menu) closeMenu(true);
        } else if (action === "self-leave" && context.selfVoice) {
          await uiContext.voiceMgr.leave();
          if (state.memberMenu === menu) closeMenu(true);
        } else if (knownModeration && ((action === "server-mute" && context.canMute) ||
                   (action === "server-deafen" && context.canDeafen))) {
          const field = action === "server-mute" ? "serverMuted" : "serverDeafened";
          if (!knownModeration[field]) {
            const config = await client.get<{ iceServers?: RTCIceServer[]; sfuUrl?: string }>("/api/v1/media/config");
            if (!current()) return;
            if (typeof config.sfuUrl !== "string" || !config.sfuUrl.trim()) {
              if (!Array.isArray(config.iceServers)) throw new Error(t("menu.voice.transportUnknown"));
              const confirmed = await confirmDialog({
                title: t(action === "server-mute" ? "menu.voice.serverMute" : "menu.voice.serverDeafen"),
                body: t("menu.voice.meshRestricted"),
              });
              if (!confirmed) return;
            }
          }
          if (!current()) return;
          const updated = readVoiceModeration(await client.patch(moderationPath(menu), { [field]: !knownModeration[field] }));
          if (updated?.workspaceId === workspaceId && updated.userId === userId &&
              uiContext.httpClient === client) applyVoiceModerationToPeek(updated);
        }
      } catch (error) {
        if (state.selectedWorkspaceId === workspaceId && uiContext.httpClient === client)
          state.status = describeError(error);
      } finally {
        menu.busy = false;
        if (state.memberMenu === menu) {
          render();
          const roleId = btn.dataset.roleId;
          if (!roleId) focusMenu(`[data-member-action="${action}"]:not(:disabled)`);
          else if (menu.submenu === "roles") focusMenu(`[data-role-id="${CSS.escape(roleId)}"]:not(:disabled)`, true);
        }
      }
    },
    "delegate-446893",
  );

  const messageForm = rootEl.querySelector<HTMLFormElement>("[data-profile-message]");
  if (messageForm?.dataset.profileMessage) {
    const userId = messageForm.dataset.profileMessage;
    const input = messageForm.querySelector<HTMLInputElement>("input")!;
    const button = messageForm.querySelector<HTMLButtonElement>("button")!;
    const status = messageForm.querySelector<HTMLElement>("[role=status]")!;
    const sessionId = uiContext.httpClient.getTokens()?.sessionId;
    const key = `${sessionId ?? state.me?.id ?? ""}:${userId}`;
    const existing = profileDrafts.get(key);
    input.value = existing?.body ?? "";
    status.textContent = existing?.sent ? t("profile.dmSent") : existing?.error ?? "";
    input.disabled = button.disabled = !!existing?.pending;
    bindEvent(input, "input", () => {
      if (input.value) profileDrafts.set(key, {body: input.value, id: crypto.randomUUID()});
      else profileDrafts.delete(key);
      status.textContent = "";
    }, "profile-message-draft");
    bindEvent(messageForm, "submit", async (event) => {
      event.preventDefault();
      const body = input.value.trim();
      if (!body || profileDrafts.get(key)?.pending) return;
      const draft = profileDrafts.get(key) ?? {body, id: crypto.randomUUID()};
      profileDrafts.set(key, draft);
      draft.pending = true;
      draft.sent = false;
      draft.error = "";
      input.disabled = button.disabled = true;
      try {
        await sendProfileMessage(userId, body, draft.id);
        draft.body = "";
        draft.sent = true;
        draft.id = crypto.randomUUID();
      } catch (error) {
        draft.error = describeError(error);
      } finally {
        draft.pending = false;
        const fresh = rootEl.querySelector<HTMLFormElement>(`[data-profile-message="${CSS.escape(userId)}"]`);
        if (fresh && uiContext.httpClient.getTokens()?.sessionId === sessionId) {
          const currentInput = fresh.querySelector("input")!;
          currentInput.value = draft.body;
          currentInput.disabled = fresh.querySelector("button")!.disabled = false;
          fresh.querySelector<HTMLElement>("[role=status]")!.textContent = draft.sent ? t("profile.dmSent") : draft.error ?? "";
          currentInput.focus({preventScroll: true});
        }
      }
    }, "profile-message-send");
  }
  const roleList = rootEl.querySelector<HTMLElement>("[data-profile-role-list]");
  if (roleList) bindEvent(roleList, "keydown", event => {
    if (event.key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    roleList.hidePopover();
    roleList.parentElement?.querySelector<HTMLButtonElement>(":scope > button")?.focus({ preventScroll: true });
  }, "profile-roles-escape");
  delegate<HTMLInputElement, "change">(rootEl, "[data-profile-role]", "change", async (_event, input) => {
    const list = input.closest<HTMLElement>("[data-profile-role-list]");
    const userId = list?.dataset.profileRoleList;
    const workspaceId = state.selectedWorkspaceId;
    if (!userId || !workspaceId || !list) return;
    const role = assignableRolesFor(userId, workspaceId).find((item) => item.id === input.dataset.profileRole);
    if (!role) { input.checked = !input.checked; return; }
    const client = uiContext.httpClient;
    const sessionId = client.getTokens()?.sessionId;
    const checked = input.checked;
    const path = `/api/v1/workspaces/${workspaceId}/roles/${role.id}/members/${userId}`;
    input.disabled = true;
    try {
      if (checked) await client.post(path);
      else await client.del(path);
      if (uiContext.httpClient !== client || client.getTokens()?.sessionId !== sessionId || state.selectedWorkspaceId !== workspaceId) return;
      state.wsRoles = state.wsRoles.map((item) => item.id !== role.id ? item : {
        ...item, memberUserIds: checked ? [...new Set([...item.memberUserIds, userId])] : item.memberUserIds.filter((id) => id !== userId),
      });
      uiContext.userColorCache = null;
      render();
    } catch (error) {
      input.checked = !checked;
      list.querySelector<HTMLElement>("[role=status]")!.textContent = describeError(error);
    } finally {
      input.disabled = false;
    }
  }, "profile-roles-toggle");

  uiContext.rootEl.querySelector<HTMLButtonElement>(".user-profile-call")
    ? bindEvent(
        uiContext.rootEl.querySelector<HTMLButtonElement>(".user-profile-call"),
        "click",
        async (ev) => {
          const userId = (ev.currentTarget as HTMLButtonElement).dataset.userId;
          if (!userId) return;
          try {
            uiContext.state.modal = null;
            uiContext.state.userProfileTarget = null;
            render();
            await uiContext.callMgr.placeCall(userId);
            applyPttModeToActiveSessions();
          } catch (err) {
            uiContext.state.status = describeError(err);
            render();
          }
        },
        "bind-448631",
      )
    : undefined;

  delegate<HTMLButtonElement, "click">(
    uiContext.rootEl,
    ".member-call",
    "click",
    async (_event, btn) => {
      const userId = btn.dataset.userId;
      if (!userId) return;
      try {
        uiContext.state.modal = null;
        await uiContext.callMgr.placeCall(userId);
        applyPttModeToActiveSessions();
      } catch (err) {
        uiContext.state.status = describeError(err);
        render();
      }
    },
    "delegate-449705",
  );
}
