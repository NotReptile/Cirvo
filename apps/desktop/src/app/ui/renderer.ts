import { setFrameTitle } from "../tauriFrame";
import { syncIncomingRingtone } from "../notificationSettings";
import { syncTaskbarUnread } from "../tauriTaskbar";
import { unreadBadgeCount } from "../unreadBadge";
import { syncAssistant } from "./assistantProfile";
import { refreshWallpaper } from "../wallpaper";
import { getAppearance, updateAppearance } from "../appearance";
import { bindEvent, patchChildren, patchElement } from "../dom";
import { syncConversationReads } from "./conversationRead";
import { canWorkspace } from "./capabilities";
import { t } from "../i18n";
import { resolveUserPresence } from "../presence";
import { icon } from "../icons";
import { polishListboxes } from "../listbox";
import { polishInputControls } from "../inputControls";
import { polishModalFocus } from "../modalFocus";
import type { RenderRegion } from "../runtime";
import { uiContext } from "../state";
import { hideTooltip } from "../tooltips";
import { escapeHtml } from "../util/html";
import { newAdminCreate } from "./adminDraft";
import {
  renderAuth,
  renderConnectionLost,
  renderForcedPasswordChange,
} from "./authentication";
import { renderCallOverlay, renderActiveCallAudioControls } from "./callView";
import { polishProfilePopover } from "./profile";
import {
  renderChannelView,
  renderChannelsBlock,
  renderDMChannelView,
  renderDMHome,
  renderDMSidebarList,
  renderEmpty,
  renderWorkspaceHeaderMenu,
} from "./channelView";
import { attachShellHandlers } from "./handlers";
import { attachCallsRegion } from "./handlersCalls";
import { attachFriendsRegion } from "./handlersFriends";
import { attachMemberMenuRegion } from "./handlersMemberMenu";
import { attachMembersRegion } from "./handlersMembers";
import { attachPresenceRegion } from "./handlersPresence";
import { attachProfileRegion } from "./handlersProfile";
import { attachSidebarRegion } from "./handlersSidebar";
import { attachWorkspaceCreateRegion } from "./handlersWorkspaceCreate";
import { armStatusAutoClear } from "./helpers";
import {
  notificationWorkspace,
  channelNotifLevel,
  renderUpdateBanner,
  renderPinsPopup,
  updatePttIndicator,
  updateTypingLine,
} from "./loaders";
import { hydrateMedia } from "./media";
import { syncMessageRows, updateMessageList } from "./messageList";
import { renderModal } from "./modals";
import {
  polishNativeControls,
  renderAccountIdentity,
  renderCategoryMenu,
  renderChannelMenu,
  renderMemberMenu,
  renderMemberSidebar,
  renderVoiceVolumeMenu,
  renderWorkspaceMenu,
} from "./shell";
import {
  attachVoiceVideoStreams,
  renderVoiceStrip,
  updateVoicePresence,
  renderActiveVoiceAudioControls,
} from "./voiceView";
import { renderVoiceOverlays, syncVoiceStageContext } from "./voiceStageMedia";

export function renderUserStrip(): string {
  const me = uiContext.state.me;
  const audio = renderActiveCallAudioControls() || renderActiveVoiceAudioControls(true);
  return `<footer class="user-strip">
    <button id="open-self-profile" class="user user-btn" data-tooltip="${t("chat.ui.openProfile")}" aria-label="${t("chat.ui.openMyProfile")}" aria-haspopup="dialog" aria-expanded="${uiContext.state.modal === "userProfile" && uiContext.state.userProfileTarget === me?.id}">
      ${renderAccountIdentity(me?.id ?? "", "strip")}
    </button>
    <div class="user-strip-actions">${audio}
      <button id="open-profile" class="ghost" data-tooltip="${t("modal.wssettings")}" aria-label="${t("modal.wssettings")}">${icon("settings")}</button>
    </div></footer>`;
}

// Точечное обновление плашки соединения без полного render(): иначе смена
// состояния сокета перестраивает интерфейс и сбрасывает полноэкранный режим
// плитки стрима, открытые настройки и введённый текст.
export function syncConnectionBanner(): void {
  const root = uiContext.rootEl;
  if (!root) return;
  const existing = root.querySelector(":scope > .conn-banner");
  const show =
    uiContext.connState === "reconnecting" &&
    !!uiContext.state.me &&
    !!root.querySelector(".shell");
  if (!show) {
    existing?.remove();
    return;
  }
  if (existing) return;
  const banner = document.createElement("div");
  banner.className = "conn-banner";
  banner.setAttribute("role", "status");
  banner.innerHTML = `<span class="conn-banner-spinner"></span>\n        ${t("conn.reconnecting")}\n      `;
  root.prepend(banner);
}

export function render(
  regions: ReadonlySet<RenderRegion> = new Set(["all"]),
): void {
  // Временный пароль нового пользователя показывается один раз и живёт, пока
  // открыта вкладка «Пользователи»: закрытие окна, смена вкладки и выход его
  // стирают, как и введённое в форму.
  if (
    (uiContext._adminCreate.result || uiContext._adminCreate.open) &&
    (uiContext.state.modal !== "admin" ||
      uiContext.state.admin.tab !== "users" ||
      !uiContext.httpClient.getTokens())
  ) {
    uiContext._adminCreate = newAdminCreate();
  }
  const { workspaces, selectedWorkspaceId, dmMode, me, callSnapshot, voiceSnapshot } = uiContext.state;
  if (regions.has("all") || regions.has("channels")) {
    syncTaskbarUnread(me && uiContext.httpClient.getTokens() ? unreadBadgeCount(uiContext.state, channelNotifLevel) : 0);
  }
  syncVoiceStageContext();
  setFrameTitle(me ? (dmMode ? t("dm.home.title") : workspaces.find(w => w.id === selectedWorkspaceId)?.name || "Cirvo") : "Cirvo");
  refreshWallpaper(!!(voiceSnapshot?.screenSharing || callSnapshot?.screenSharing));
  armStatusAutoClear();
  // Пере-рендер уносит hover-элемент из DOM — открытый тултип залипал бы.
  hideTooltip();
  const incoming = uiContext.state.callSnapshot;
  syncIncomingRingtone(incoming?.state === "incoming" ? incoming.callId : null,
    !!uiContext.state.me && uiContext.state.me.presenceMode !== "dnd" && !!uiContext.httpClient.getTokens());
  if (!uiContext.httpClient.getTokens()) {
    syncAssistant();
    renderAuth();
    return;
  }
  if (uiContext.state.bootError && !uiContext.state.me) {
    renderConnectionLost();
    return;
  }
  if (uiContext.state.me?.mustChangePassword) {
    renderForcedPasswordChange();
    return;
  }
  if (!regions.has("all") && uiContext.rootEl.querySelector(".shell")) {
    renderRegions(regions);
    if (regions.has("modal") || regions.has("messages")) syncConversationReads();
    syncAssistant();
    return;
  }
  // C.4: фиксируем bottom-offset ДО уничтожения старого message-list,
  // чтобы после re-render позиция чтения не уехала. Если значение уже
  // задано (loadOlderMessages с pre-prepend высотой) — не перетираем.
  if (
    !uiContext.state.stickToBottom &&
    uiContext.state.restoreScrollBottom === null
  ) {
    const oldList =
      uiContext.rootEl.querySelector<HTMLDivElement>("#message-list");
    if (oldList) {
      uiContext.state.restoreScrollBottom =
        oldList.scrollHeight - oldList.scrollTop - oldList.clientHeight;
    }
  }

  renderShell();
  syncConversationReads();
  syncAssistant();

  // Wave 2: #typing-line пересоздан пустым — восстанавливаем из map.
  updateTypingLine();
}

export function renderShell(): void {
  const me = uiContext.state.me;
  const selectedChannel = uiContext.state.channels.find(
    (c) => c.id === uiContext.state.selectedChannelId,
  );
  const selectedDM = uiContext.state.dms.find(
    (d) => d.channelId === uiContext.state.selectedChannelId,
  );
  const selectedWorkspace = uiContext.state.workspaces.find(
    (w) => w.id === uiContext.state.selectedWorkspaceId,
  );
  const canModerate = !!selectedWorkspace && canWorkspace("invite.manage", selectedWorkspace.id);
  const dmMode = uiContext.state.dmMode;
  // member-sidebar только для workspace-каналов
  const showMembers =
    !!selectedChannel && selectedChannel.kind !== "voice" && uiContext.state.memberSidebarOpen && !dmMode;

  const counts = new Map<string, number>();
  const dmMentions = new Map<string, number>();
  let personal = uiContext.state.dmUnreadTotal;
  for (const item of uiContext.state.notifications) {
    if (item.readAt) continue;
    const workspace = notificationWorkspace(item);
    if (workspace) counts.set(workspace, (counts.get(workspace) ?? 0) + 1);
    else if (item.payload.channelId && ["reply","mention","mention_everyone"].includes(item.kind)) {
      const channel = item.payload.channelId;
      dmMentions.set(channel, (dmMentions.get(channel) ?? 0) + 1);
    } else personal++;
  }
  for (const [channel, count] of dmMentions) {
    const unread = uiContext.state.dms.find(dm => dm.channelId === channel)?.unreadCount ?? 0;
    personal += Math.max(0, count - unread);
  }
  const badge = (count: number) => count > 0
    ? `<span class="ws-rail-badge">${count > 99 ? "99+" : count}</span>` : "";

  patchChildren(
    uiContext.rootEl,
    `
    ${
      uiContext.connState === "reconnecting" && me
        ? `
      <div class="conn-banner" role="status">
        <span class="conn-banner-spinner"></span>
        ${t("conn.reconnecting")}
      </div>
    `
        : ""
    }
    ${me ? renderUpdateBanner() : ""}
    <div class="shell${showMembers ? " with-members" : ""}${uiContext.state.callSnapshot?.state === "active" ? " has-call-bar" : ""}"${uiContext.state.modal === "settings" ? " data-settings-open" : ""}>
      <aside class="ws-rail">
        <button id="ws-rail-dm" class="ws-rail-icon ws-rail-home${dmMode ? " active" : ""}" data-tooltip="${t("dm.home.title")}" aria-label="${t("dm.home.title")}">
          ${icon("users")}
          ${badge(personal)}
        </button>
        <div class="ws-rail-divider"></div>
        ${uiContext.state.workspaces
          .map((ws) => {
            const active =
              !dmMode && ws.id === uiContext.state.selectedWorkspaceId
                ? " active"
                : "";
            const mediaAttr = ws.avatarMediaId
              ? ` data-avatar-media="${escapeHtml(ws.avatarMediaId)}"`
              : "";
            return `
          <button class="ws-rail-icon${active}" data-ws="${ws.id}"${mediaAttr} data-tooltip="${escapeHtml(ws.name)}" aria-label="${escapeHtml(ws.name)}">
            <span class="ws-rail-letter">${escapeHtml(ws.name.charAt(0).toUpperCase())}</span>${badge(counts.get(ws.id) ?? 0)}
          </button>
        `;
          })
          .join("")}
        <div class="ws-rail-spacer"></div>
        <button id="rail-channels" class="ws-rail-icon rail-tool" aria-expanded="${!getAppearance().channelsCollapsed}" data-tooltip="${t("rail.channels")}" aria-label="${t("rail.channels")}">${icon("panel", {size:19})}</button>
        <button id="ws-rail-create" class="ws-rail-icon rail-tool" data-tooltip="${t("rail.create")}" aria-label="${t("rail.create")}">${icon("plus", {size:19})}</button>
        <button id="ws-rail-invite" class="ws-rail-icon rail-tool" data-tooltip="${t("rail.accept")}" aria-label="${t("rail.accept")}">${icon("join", {size:19})}</button>
      </aside>
      <aside class="ch-panel">
        <header class="ch-panel-header">
          ${
            dmMode || !selectedWorkspace
              ? `<span class="ch-panel-title">${dmMode ? t("dm.home.title") : t("chat.ui.noWorkspace")}</span>`
              : `<button id="open-ws-menu" class="ch-panel-title ch-panel-menu-btn" aria-haspopup="menu" aria-expanded="${uiContext.state.workspaceMenuOpen ? "true" : "false"}">
                 <span>${escapeHtml(selectedWorkspace.name)}</span>
                 <span class="ch-panel-menu-glyph">${icon("chevron-down", { size: 16 })}</span>
               </button>`
          }
          ${uiContext.state.workspaceMenuOpen && !dmMode && selectedWorkspace ? renderWorkspaceHeaderMenu(selectedWorkspace, canModerate) : ""}
        </header>
        <div class="ch-panel-body">
          <div id="region-channels">
          ${
            dmMode
              ? renderDMSidebarList()
              : uiContext.state.selectedWorkspaceId
                ? renderChannelsBlock()
                : `<div class="ch-panel-empty">${t("chat.ui.chooseWorkspace")}</div>`
          }
          </div>
        </div>
        <div id="region-voice">${renderVoiceStrip()}</div>
        ${renderUserStrip()}
      </aside>
      <main class="content">
        ${
          selectedChannel
            ? renderChannelView(selectedChannel)
            : selectedDM
              ? renderDMChannelView(selectedDM)
              : dmMode
                ? renderDMHome()
                : renderEmpty()
        }
      </main>
      ${showMembers ? renderMemberSidebar() : ""}
      <div id="action-feedback" aria-live="polite" aria-atomic="true"></div>
      <div id="region-status" role="status">${uiContext.state.status ? `<div class="status-bar">${escapeHtml(uiContext.state.status)}</div>` : ""}</div>
      <div id="region-modal">${renderModal()}</div>
      <div id="region-call">${renderCallOverlay()}</div>
      <div id="region-voice-overlays">${renderVoiceOverlays()}</div>
      ${renderChannelMenu()}
      ${renderWorkspaceMenu()}
      ${renderMemberMenu()}
      ${renderCategoryMenu()}
      ${renderVoiceVolumeMenu()}
    </div>
  `,
  );
  const panelToggle = uiContext.rootEl.querySelector<HTMLButtonElement>("#rail-channels");
  if (panelToggle) bindEvent(panelToggle, "click", () => {
    const collapsed = !getAppearance().channelsCollapsed;
    updateAppearance({ channelsCollapsed: collapsed });
    panelToggle.setAttribute("aria-expanded", String(!collapsed));
  }, "toggle-channel-panel");
  syncMessageRows();
  attachShellHandlers();
  attachVoiceVideoStreams();
  updatePttIndicator();
  polishListboxes(uiContext.rootEl);
  polishNativeControls(uiContext.rootEl);
  polishInputControls(uiContext.rootEl);
  polishModalFocus();
  polishProfilePopover();
}

export function renderRegions(regions: ReadonlySet<RenderRegion>): void {
  const patch = (selector: string, html: string) => {
    const el = uiContext.rootEl.querySelector<HTMLElement>(selector);
    if (el) patchChildren(el, html);
  };
  if (regions.has("presence")) {
    for (const badge of uiContext.rootEl.querySelectorAll<HTMLElement>("[data-admin-presence]")) {
      const user = uiContext.state.admin.users.find(u => u.id === badge.dataset.adminPresence);
      if (!user) continue;
      const status = resolveUserPresence(user.id, user.presenceMode ? user : uiContext.state.members.find(m => m.userId === user.id));
      badge.textContent = t("presence.mode." + status.mode);
      badge.classList.toggle("active", status.online);
    }
    updateVoicePresence();
    const strip = uiContext.rootEl.querySelector<HTMLElement>(".user-strip");
    if (strip) patchElement(strip, renderUserStrip());
    const members = uiContext.rootEl.querySelector<HTMLElement>(".member-sidebar");
    if (members) patchElement(members, renderMemberSidebar());
    patch("#region-channels", uiContext.state.dmMode ? renderDMSidebarList() : renderChannelsBlock());
    const dm = uiContext.state.dms.find((d) => d.channelId === uiContext.state.selectedChannelId);
    if (dm) {
      const template = document.createElement("template");
      template.innerHTML = renderDMChannelView(dm);
      const fresh = template.content.querySelector<HTMLElement>(".dm-channel-header");
      const current = uiContext.rootEl.querySelector<HTMLElement>(".dm-channel-header");
      if (fresh && current) patchElement(current, fresh.outerHTML);
    } else if (uiContext.state.dmMode && !uiContext.state.selectedChannelId) patch("main.content", renderDMHome());
    if (uiContext.state.modal === "userProfile" || uiContext.state.modal === "members") patch("#region-modal", renderModal());
    attachPresenceRegion();
    attachProfileRegion();
    attachMembersRegion();
    attachMemberMenuRegion();
    attachSidebarRegion();
    attachFriendsRegion();
    attachCallsRegion();
  }
  if (regions.has("messages")) updateMessageList();
  if (regions.has("pins")) {
    const open = uiContext.state.pinsPopupOpen &&
      uiContext.state.channelPinsChannelId === uiContext.state.selectedChannelId;
    const button = uiContext.rootEl.querySelector("#open-pins");
    button?.setAttribute("aria-expanded", String(open));
    button?.classList.toggle("active", open);
    patch("#region-pins", open ? renderPinsPopup() : "");
    const popup = uiContext.rootEl.querySelector("#channel-pins");
    if (popup) hydrateMedia(popup);
  }
  if (regions.has("members")) {
    const el = uiContext.rootEl.querySelector<HTMLElement>(".member-sidebar");
    if (el) patchElement(el, renderMemberSidebar());
  }
  if (regions.has("channels"))
    patch(
      "#region-channels",
      uiContext.state.dmMode ? renderDMSidebarList() : renderChannelsBlock(),
    );
  if (regions.has("voice")) {
    patch("#region-voice", renderVoiceStrip());
    patch("#region-voice-overlays", renderVoiceOverlays());
    const channel = uiContext.state.channels.find(
      (c) => c.id === uiContext.state.selectedChannelId,
    );
    if (channel?.kind === "voice")
      patch("main.content", renderChannelView(channel));
  }
  if (regions.has("call")) {
    patch("#region-call", renderCallOverlay());
    uiContext.rootEl
      .querySelector(".shell")
      ?.classList.toggle(
        "has-call-bar",
        uiContext.state.callSnapshot?.state === "active",
      );
  }
  if (regions.has("voice") || regions.has("call")) {
    const strip = uiContext.rootEl.querySelector<HTMLElement>(".user-strip");
    if (strip) patchElement(strip, renderUserStrip());
  }
  if (regions.has("modal")) {
    patch("#region-modal", renderModal());
    const results = uiContext.rootEl.querySelector("#search-content");
    if (results) hydrateMedia(results);
    uiContext.rootEl.querySelector(".shell")?.toggleAttribute("data-settings-open", uiContext.state.modal === "settings");
  }
  patch(
    "#region-status",
    uiContext.state.status
      ? '<div class="status-bar">' +
          escapeHtml(uiContext.state.status) +
          "</div>"
      : "",
  );
  if (regions.has("members")) {
    attachMembersRegion();
    attachMemberMenuRegion();
  }
  if (regions.has("channels")) {
    attachSidebarRegion();
    attachFriendsRegion();
    attachWorkspaceCreateRegion();
  }
  if (regions.has("voice") || regions.has("call")) attachShellHandlers();
  if (regions.has("modal")) attachShellHandlers();
  polishListboxes(uiContext.rootEl);
  polishNativeControls(uiContext.rootEl);
  polishInputControls(uiContext.rootEl);
  polishModalFocus();
  polishProfilePopover();
  if (regions.has("members") || regions.has("channels"))
    hydrateMedia(uiContext.rootEl);
  attachVoiceVideoStreams();
  updatePttIndicator();
}
