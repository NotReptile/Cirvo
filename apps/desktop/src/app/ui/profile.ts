import { roleDisplayName } from "../roleName";
import { isProfileEffect } from "../profileCollections";
import { icon } from "../icons";
import { t } from "../i18n";
import { requestRender as render } from "../runtime";
import { uiContext } from "../state";
import { resolveUserPresence, presenceRevision, applyPresenceSnapshot } from "../presence";
import type { ProfileWidget, UserProfileData } from "../types";
import { escapeHtml } from "../util/html";
import { badgeHtml, nameGradientStyle, parseGradient } from "./callView";
import { renderBody } from "./messageView";
import { presenceDotClass, presenceLabel, privateStatusDuration, renderAvatar, renderStatusMenu } from "./shell";
import { applyAppearanceSnapshot, profileAppearanceRevision } from "./profileAppearance";
import { assistantId, assistantName, assistantProfileOpen, renderAssistantProfile, refreshAssistant } from "./assistantProfile";
import { assignableRolesFor } from "./workspaceRoles";
import { bindMusicProfile, getMusicProfile, renderMusicProfile } from "./musicProfile";
import { botAvatarAttrs, renderAssistantBanner } from "./botArtwork";

type ProfileVisuals = Omit<UserProfileData, "id" | "customStatus">;

export function renderProfileCardVisuals(
  profile: ProfileVisuals,
  slots: { close?: string; avatar?: string; banner?: string; avatarActions?: string; nameAction?: string; details?: string; actions?: string; self?: boolean } = {},
): string {
  const {
    avatarMediaId,
    bannerMediaId,
    badgeEmoji,
    badgeLabel,
    avatarDecoration,
    profileEffect,
    bio,
    username,
    nameGradient,
    presenceMode,
  } = profile;
  const name = profile.displayName || username;
  const theme = parseGradient(profile.profileTheme);
  const color = profile.bannerColor && CSS.supports("color", profile.bannerColor)
    ? profile.bannerColor
    : "";
  const tone = theme ? `--profile-a:${theme[0]};--profile-b:${theme[1]};` : "";
  const banner = color ? `background-color:${escapeHtml(color)};` :
    theme ? "background-image:linear-gradient(135deg,var(--profile-a),var(--profile-b));" : "";
  const bannerStyle = banner ? ` style="${tone}${banner}"` : "";
  const bannerAttrs = bannerMediaId ? ` data-banner-media="${escapeHtml(bannerMediaId)}"` : "";
  const cardStyle = tone ? ` data-profile-tone style="${tone}"` : "";
  const effect = profileEffect && isProfileEffect(profileEffect) ? profileEffect : "";
  const identity = `<div class="user-profile-name"><span${nameGradientStyle(nameGradient)}>${escapeHtml(name)}</span>${badgeHtml(badgeEmoji, badgeLabel)}${slots.nameAction ?? ""}</div>
      ${username ? `<div class="user-profile-username">@${escapeHtml(username)}</div>` : ""}`;
  return `
    <div class="user-profile-banner"${bannerStyle}${bannerAttrs}${tone ? " data-profile-tone" : ""}>
      ${slots.banner ?? ""}
      ${effect ? `<div class="profile-effect profile-effect-${effect}" aria-hidden="true"></div>` : ""}
    </div>
    ${slots.close ?? ""}
    <div class="user-profile-avatar-row">
      <div class="user-profile-avatar-wrap"${cardStyle}>
        ${slots.avatar ?? renderAvatar({ avatarMediaId, fallbackText: name, sizePx: 76, className: "user-profile-avatar", decoration: avatarDecoration })}
        ${presenceMode ? `<span class="user-profile-dot ${presenceDotClass(presenceMode)}"></span>` : ""}
      </div>
      ${slots.self ? `<div class="profile-identity">${identity}</div>` : slots.avatarActions ?? ""}
    </div>
    <div class="user-profile-card"${cardStyle}>
      ${slots.self ? "" : identity}
      ${slots.details ?? ""}
      ${bio ? `<div class="user-profile-bio">${renderBody(bio)}</div>` : ""}
      ${slots.actions ?? ""}
    </div>
  `;
}

// Компактный профиль возле участника, автора сообщения или своей панели.
// Собственный профиль использует me; чужой — свежие данные и presence cache.
export function renderUserProfilePopup(): string {
  const userId = uiContext.state.userProfileTarget;
  if (!userId) return "";
  if (musicProfile?.userId === userId) {
    return renderProfilePopover(musicProfile.name, renderMusicProfile(musicProfile, profileCloseButton()));
  }
  if (userId === assistantId) {
    return renderProfilePopover(assistantName(), renderProfileCardVisuals({displayName: assistantName(), username: "assistant"}, {
      close: profileCloseButton(),
      avatar: `<span class="avatar-pic user-profile-avatar assistant-avatar" aria-hidden="true"${botAvatarAttrs("assistant")}></span>`,
      banner: renderAssistantBanner(),
      details: renderAssistantProfile(),
    }), "assistant");
  }
  const member = uiContext.state.members.find((m) => m.userId === userId);
  const dm = uiContext.state.dms.find((d) => d.peer.userId === userId);
  const isSelf = userId === uiContext.state.me?.id;
  // I.6: source-of-truth для расширенных полей — state.userProfileData
  // (тянется лениво при openUserProfile) либо state.me для self.
  const extras = isSelf ? uiContext.state.me : uiContext.state.userProfileData;
  const identity = extras ?? member ?? dm?.peer;
  const name = identity?.displayName || identity?.username || member?.displayName || dm?.peer.displayName || t("members.table.user");
  const username = identity?.username || member?.username || dm?.peer.username || "";
  const presence = resolveUserPresence(userId, extras ?? member ?? dm?.peer);
  const presenceMode = presence.mode;
  const customStatus = presence.customStatus;
  const editingStatus = isSelf && uiContext.state.statusMenu !== null;
  const role = member?.role;
  const workspaceId = uiContext.state.selectedWorkspaceId;
  const workspaceRoles = uiContext.state.wsRoles.filter((item) => item.workspaceId === workspaceId);
  const memberRoles = workspaceRoles.filter((item) => item.memberUserIds.includes(userId) || item.code === role);
  const editableRoles = member && workspaceId && !uiContext.state.dmMode ? assignableRolesFor(userId, workspaceId, workspaceRoles) : [];
  const rolePills = memberRoles.map((item) => `<span class="role-badge">
    <span class="role-color-dot" style="background:${escapeHtml(item.color ?? "var(--text-mute)")}"></span>${escapeHtml(roleDisplayName(item))}</span>`).join("");
  const roleEditor = editableRoles.length ? `<div class="user-profile-role-editor">
      <button type="button" popovertarget="profile-role-list" aria-label="${t("profile.editRoles")}" data-tooltip="${t("profile.editRoles")}">${icon("plus", {size: 15})}</button>
      <div id="profile-role-list" popover="auto" role="dialog" aria-label="${t("profile.editRoles")}" class="user-profile-role-list" data-profile-role-list="${escapeHtml(userId)}">
      <header>${t("profile.editRoles")} <button type="button" popovertarget="profile-role-list" popovertargetaction="hide" aria-label="${t("common.close")}" autofocus>${icon("x", {size: 15})}</button></header>
      ${editableRoles.map((item) => `<label class="settings-check"><input type="checkbox" data-profile-role="${escapeHtml(item.id)}"
        ${item.memberUserIds.includes(userId) ? "checked" : ""}><span>${escapeHtml(roleDisplayName(item))}</span></label>`).join("")}
      <span class="user-profile-inline-status" role="status"></span></div>
    </div>` : "";
  const note = uiContext.userNoteCache.get(userId) ?? "";
  const noteHint = escapeHtml(note || t("profile.noteHint"));
  const noteEditor = isSelf ? "" : `<div class="user-profile-note-editor" data-note-user="${escapeHtml(userId)}">
    <button class="user-profile-note-toggle" type="button" data-profile-note-toggle popovertarget="profile-note-panel"
      aria-label="${t("profile.noteLabel")}" aria-description="${noteHint}" data-tooltip="${noteHint}">${icon("note", {size: 15})}</button>
    <form class="user-profile-note" id="profile-note-panel" popover="auto" role="dialog" aria-label="${t("profile.noteLabel")}">
      <label for="user-note-input">${t("profile.noteLabel")}</label>
      <textarea id="user-note-input" maxlength="2000" rows="3" placeholder="${t("profile.notePlaceholder")}" autofocus>${escapeHtml(note)}</textarea>
      <div class="user-profile-note-actions">
        <button type="button" class="ghost" aria-label="${t("profile.noteDelete")}" data-tooltip="${t("profile.noteDelete")}" data-profile-note-clear ${note ? "" : "hidden"}>${icon("trash", {size: 14})}</button>
        <button type="submit" class="primary">${t("common.save")}</button></div>
      <span class="user-profile-inline-status" role="status"></span>
    </form>
  </div>`;
  const inCall = uiContext.state.callSnapshot !== null;
  // Wave 7: стиль профиля. member-данные — fallback для self/без-GET кейсов.
  const profileTheme = extras?.profileTheme ?? member?.profileTheme ?? dm?.peer.profileTheme;
  const nameGradient = extras?.nameGradient ?? member?.nameGradient ?? dm?.peer.nameGradient;
  const badgeEmoji = extras?.badgeEmoji ?? member?.badgeEmoji ?? dm?.peer.badgeEmoji;
  const badgeLabel = extras?.badgeLabel ?? member?.badgeLabel ?? dm?.peer.badgeLabel;
  const avatarDecoration = extras?.avatarDecoration ?? member?.avatarDecoration ?? dm?.peer.avatarDecoration;
  const profileEffect = extras?.profileEffect ?? member?.profileEffect;
  const roles = role || rolePills ? `<div class="user-profile-role">${rolePills || `<span class="role-badge role-${escapeHtml(role!)}">${escapeHtml(["owner", "admin", "moderator", "member"].includes(role!) ? t("profile.role." + role) : role!)}</span>`}${roleEditor}</div>` : "";
  const duration = isSelf ? privateStatusDuration(uiContext.state.me) : "";
  const caption = customStatus ? `<span class="user-profile-status">${escapeHtml(customStatus)}</span>` : "";
  const details = isSelf ? `${roles}
    <button type="button" id="open-status" class="user-profile-status-select"
      aria-label="${escapeHtml(t("presence.menu.open", { mode: presenceLabel(presenceMode) }))}"${duration ? ' aria-describedby="profile-status-duration"' : ""}>
      <span class="presence-dot ${presenceDotClass(presenceMode)}" aria-hidden="true"></span>
      <span class="user-profile-status-label">
        <span class="profile-mode">${presenceLabel(presenceMode)}
          ${duration ? `<small id="profile-status-duration">${escapeHtml(duration)}</small>` : ""}
        </span>
        ${caption}
      </span>
      ${icon("chevron-down", { size: 17 })}
    </button>` : `<div class="user-profile-presence"><span class="presence-dot ${presenceDotClass(presenceMode)}"></span>${presenceLabel(presenceMode)}</div>${caption}${roles}`;
  const actions = `
          ${renderProfileWidgets()}
          ${
            isSelf
              ? `<button type="button" data-self-profile-edit>${icon("pencil")} ${t("profile.edit")}</button>
                `
              : `<form class="user-profile-quick-message" data-profile-message="${escapeHtml(userId)}">
                  <input name="message" aria-label="${t("profile.dmLabel")}" autocomplete="off" maxlength="4000" placeholder="${escapeHtml(t("profile.dmTo", {user: username ? "@" + username : name}))}">
                  <button type="submit" class="ghost" aria-label="${t("chat.send.action")}">${icon("send")}</button>
                  <span class="user-profile-inline-status" role="status"></span>
                </form>`
          }
  `;
  return renderProfilePopover(name, renderProfileCardVisuals({
    displayName: name, username, avatarMediaId: identity?.avatarMediaId,
    bannerMediaId: extras?.bannerMediaId ?? member?.bannerMediaId ?? dm?.peer.bannerMediaId,
    bannerColor: extras?.bannerColor ?? member?.bannerColor ?? dm?.peer.bannerColor,
    bio: editingStatus ? undefined : extras?.bio, profileTheme, nameGradient, badgeEmoji, badgeLabel,
    avatarDecoration, profileEffect, presenceMode: editingStatus ? uiContext.state.statusMenu?.pendingMode ?? presenceMode : presenceMode,
  }, {
    self: isSelf,
    close: profileCloseButton(),
    avatarActions: isSelf ? "" : `<div class="user-profile-secondary-actions">
      ${!inCall ? `<button type="button" class="user-profile-call" data-user-id="${escapeHtml(userId)}" aria-label="${t("menu.call")}" data-tooltip="${t("menu.call")}">${icon("phone", {size: 16})}</button>` : ""}
      ${renderProfileFriendActions(userId)}
    </div>`,
    nameAction: noteEditor,
    details: editingStatus ? renderStatusMenu() : details,
    actions: editingStatus ? "" : actions,
  }), isSelf ? "self" : "member");
}

function profileCloseButton(): string {
  return `<button type="button" class="user-profile-close" data-modal-close aria-label="${t("common.close")}">${icon("x", {size: 18})}</button>`;
}

function renderProfilePopover(name: string, content: string, kind: "self" | "member" | "assistant" = "member"): string {
  const nonmodal = kind === "assistant";
  const label = kind === "self" && uiContext.state.statusMenu ? t("presence.menu.title") : t("profile.named", {name});
  const popup = `<div class="modal user-profile-popup${kind === "member" ? "" : " " + kind + "-profile"}" role="dialog"
    aria-label="${escapeHtml(label)}"${nonmodal ? " data-nonmodal-profile" : ""}>${content}</div>`;
  return nonmodal ? popup : `<div class="modal-backdrop user-profile-backdrop" data-modal-close>${popup}</div>`;
}

// Wave 7 (I.13): иконка виджета-ссылки по домену. Эмодзи вместо SVG —
// тот же «без ассетов» подход, что у звуков и рамок.
export function widgetIcon(rawURL: string): string {
  let host = "";
  try {
    host = new URL(rawURL).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return "🔗";
  }
  if (host === "github.com" || host.endsWith(".github.io")) return "🐙";
  if (host === "twitch.tv" || host.endsWith(".twitch.tv")) return "📺";
  if (host.includes("steamcommunity") || host.includes("steampowered"))
    return "🎮";
  if (host === "youtube.com" || host === "youtu.be") return "▶️";
  if (host === "t.me" || host === "telegram.org") return "✈️";
  if (host === "discord.gg" || host === "discord.com") return "👾";
  return "🔗";
}

// Блок виджетов в profile-popup. null = ещё грузится (не показываем),
// пустой массив = виджетов нет.
export function renderProfileWidgets(): string {
  const widgets = uiContext.state.userProfileWidgets;
  if (!widgets || widgets.length === 0) return "";
  return `
    <div class="user-profile-widgets">
      ${widgets
        .map(
          (w) => `
        <a class="profile-widget" href="${escapeHtml(w.url)}" target="_blank" rel="noopener noreferrer nofollow" data-tooltip="${escapeHtml(w.url)}">
          <span class="profile-widget-icon">${widgetIcon(w.url)}</span>
          <span class="profile-widget-label">${escapeHtml(w.label)}</span>
        </a>
      `,
        )
        .join("")}
    </div>
  `;
}

// Wave 3: кнопки дружбы/блока в profile-popup, по текущему статусу пары.
export function renderProfileFriendActions(userId: string): string {
  const rel = uiContext.state.friends.find((f) => f.userId === userId);
  const status = rel?.status;
  const button = (action: string, label: string, symbol: Parameters<typeof icon>[0]) =>
    `<button type="button" data-friend-${action}="${escapeHtml(userId)}" aria-label="${label}" data-tooltip="${label}">${icon(symbol, {size: 16})}</button>`;
  if (status === "blocked") return button("unblock", t("friends.unblock"), "shield");
  const friend = status === "accepted" ? button("remove-confirm", t("profile.removeFriend"), "users")
    : status === "pending_out" ? button("remove", t("profile.cancelRequest"), "clock")
    : status === "pending_in" ? button("accept", t("profile.acceptRequest"), "check")
    : button("add", t("profile.addFriend"), "user-plus");
  return friend + button("block", t("profile.blockUser"), "ban");
}

let profileRequest = 0;
let musicProfile: ReturnType<typeof getMusicProfile>;
let profileOpener: HTMLElement | null = null;
let profileOpenerSelector: string | null = null;
let profileWasOpen = false;
let restoreOpenerFocus = true;

function currentProfileOpener(): HTMLElement | null {
  if (profileOpener?.isConnected) return profileOpener;
  return profileOpenerSelector ? uiContext.rootEl.querySelector<HTMLElement>(profileOpenerSelector) : null;
}

let focusedPopup: HTMLElement | null = null;
export function polishProfilePopover(): void {
  const popup = uiContext.rootEl.querySelector<HTMLElement>(".user-profile-popup");
  if (!popup?.classList.contains("self-profile")) uiContext.state.statusMenu = null;
  if (!popup) {
    focusedPopup = null;
    if (profileWasOpen && restoreOpenerFocus && uiContext.state.modal === null) currentProfileOpener()?.focus({ preventScroll: true });
    profileWasOpen = false;
    restoreOpenerFocus = true;
    return;
  }
  profileWasOpen = true;
  if (musicProfile) bindMusicProfile(popup, musicProfile);
  const opener = currentProfileOpener();
  const nonmodal = popup.hasAttribute("data-nonmodal-profile");
  const anchor = opener ? opener.getBoundingClientRect() : uiContext.state.userProfileAnchor;
  const rect = popup.getBoundingClientRect();
  const margin = 8;
  let x = (window.innerWidth - rect.width) / 2;
  let y = (window.innerHeight - rect.height) / 2;
  if (anchor) {
    const below = anchor.y + anchor.height + margin;
    const left = anchor.x - rect.width - margin;
    const right = anchor.x + anchor.width + margin;
    const above = anchor.y - rect.height - margin;
    const alignedBelow = anchor.x + rect.width <= window.innerWidth - margin;
    if (nonmodal && below + rect.height <= window.innerHeight - margin && (alignedBelow || left < margin)) {
      x = anchor.x;
      y = below;
    } else if (nonmodal && left < margin && above >= margin) {
      x = anchor.x;
      y = above;
    } else {
      x = nonmodal && left >= margin ? left : right;
      if (x + rect.width > window.innerWidth - margin) x = left;
      if (x < margin) x = anchor.x;
      y = anchor.y + rect.height <= window.innerHeight - margin ? anchor.y : above;
    }
  }
  popup.style.left = `${Math.max(margin, Math.min(x, window.innerWidth - rect.width - margin))}px`;
  popup.style.top = `${Math.max(margin, Math.min(y, window.innerHeight - rect.height - margin))}px`;
  if (focusedPopup !== popup) {
    focusedPopup = popup;
    popup.querySelector<HTMLElement>("button[data-modal-close]")?.focus({ preventScroll: nonmodal });
  }
}

globalThis.window?.addEventListener("resize", polishProfilePopover);
globalThis.window?.addEventListener("scroll", () => {
  if (!assistantProfileOpen()) return;
  if (!currentProfileOpener()) {
    dismissAssistantProfile(false);
    return;
  }
  polishProfilePopover();
}, true);

globalThis.window?.addEventListener("pointerdown", event => {
  if (!assistantProfileOpen()) return;
  const popup = uiContext.rootEl.querySelector("[data-nonmodal-profile]");
  if (!popup || !(event.target instanceof Node) || popup.contains(event.target) || currentProfileOpener()?.contains(event.target)) return;
  dismissAssistantProfile(false);
}, true);

function renderAssistantPopover(): void {
  const history = uiContext.rootEl.querySelector<HTMLElement>("#message-list");
  if (history) uiContext.state.restoreScrollBottom = history.scrollHeight - history.clientHeight - history.scrollTop;
  render(new Set(["modal"]));
}

export function dismissAssistantProfile(restoreFocus: boolean): void {
  restoreOpenerFocus = restoreFocus;
  uiContext.state.modal = null;
  uiContext.state.userProfileTarget = null;
  renderAssistantPopover();
}

export function openUserProfile(userId: string, anchor?: HTMLElement): void {
  uiContext.state.statusMenu = null;
  if (userId === assistantId && assistantProfileOpen() && anchor === currentProfileOpener()) {
    dismissAssistantProfile(true);
    return;
  }
  const request = ++profileRequest;
  const current = () => request === profileRequest && uiContext.state.modal === "userProfile" && uiContext.state.userProfileTarget === userId;
  profileOpener = anchor ?? null;
  profileOpenerSelector = null;
  if (anchor?.id) profileOpenerSelector = `#${CSS.escape(anchor.id)}`;
  else if (anchor?.dataset.memberUser) profileOpenerSelector = `[data-member-user="${CSS.escape(anchor.dataset.memberUser)}"]`;
  else if (anchor?.dataset.friendProfile) profileOpenerSelector = `[data-friend-profile="${CSS.escape(anchor.dataset.friendProfile)}"]`;
  else if (anchor?.hasAttribute("data-assistant-profile")) {
    const message = anchor.closest<HTMLElement>(".message[data-id]");
    const kind = anchor.matches(".profile-name-button") ? ".profile-name-button" : ".assistant-avatar";
    if (message) profileOpenerSelector = `.message[data-id="${CSS.escape(message.dataset.id!)}"] [data-assistant-profile]${kind}`;
  }
  else if (anchor?.dataset.profileUser) {
    const message = anchor.closest<HTMLElement>(".message[data-id]");
    const tile = anchor.closest<HTMLElement>("[data-voice-tile]");
    const inline = anchor.closest<HTMLElement>("[data-voice-inline-session]");
    let parent = "";
    if (message) parent = `.message[data-id="${CSS.escape(message.dataset.id!)}"] `;
    else if (tile) parent = `[data-voice-tile="${CSS.escape(tile.dataset.voiceTile!)}"] `;
    else if (inline) parent = `[data-voice-channel="${CSS.escape(inline.dataset.voiceChannel!)}"][data-voice-inline-session="${CSS.escape(inline.dataset.voiceInlineSession!)}"] `;
    const kind = [".profile-name-button", ".profile-avatar-button", ".voice-name", ".voice-tile-avatar-button", ".voice-inline-profile"]
      .find(selector => anchor.matches(selector)) ?? "";
    profileOpenerSelector = `${parent}[data-profile-user="${CSS.escape(anchor.dataset.profileUser)}"]${kind}`;
  }
  if (profileOpener) profileOpener.focus({ preventScroll: userId === assistantId });
  const rect = anchor?.getBoundingClientRect();
  uiContext.state.userProfileAnchor = rect ? { x: rect.x, y: rect.y, width: rect.width, height: rect.height } : null;
  uiContext.state.userProfileTarget = userId;
  uiContext.state.userProfileData = null;
  uiContext.state.userProfileWidgets = null;
  uiContext.state.modal = "userProfile";
  musicProfile = getMusicProfile(userId, anchor);
  if (musicProfile) {
    uiContext.state.memberMenu = null;
    render();
    return;
  }
  if (userId === assistantId) {
    const menuOpen = uiContext.state.memberMenu !== null;
    uiContext.state.memberMenu = null;
    if (menuOpen) render();
    else renderAssistantPopover();
    void refreshAssistant();
    return;
  }
  // Wave 7 (I.13): виджеты грузим для любого профиля, включая свой.
  void (async () => {
    try {
      const data = await uiContext.httpClient.get<{ items: ProfileWidget[] }>(
        `/api/v1/users/${userId}/widgets`,
      );
      if (current()) {
        uiContext.state.userProfileWidgets = data.items ?? [];
        render();
      }
    } catch {
      /* нет виджетов / сеть — блок просто не покажется */
    }
  })();
  // I.6(c): если юзер уже в state.members и у нас есть extended-поля
  // (bio/banner) — используем их сразу, popup открывается мгновенно.
  // GET всё равно дёргаем — данные могли устареть; но первичный рендер
  // не пустой.
  const cached = uiContext.state.members.find((m) => m.userId === userId);
  if (
    cached &&
    (cached.bio !== undefined ||
      cached.bannerColor !== undefined ||
      cached.bannerMediaId !== undefined)
  ) {
    uiContext.state.userProfileData = {
      id: cached.userId,
      username: cached.username,
      displayName: cached.displayName,
      avatarMediaId: cached.avatarMediaId,
      bio: cached.bio,
      bannerColor: cached.bannerColor,
      bannerMediaId: cached.bannerMediaId,
      presenceMode: cached.presenceMode,
      customStatus: cached.customStatus,
      profileTheme: cached.profileTheme,
      nameGradient: cached.nameGradient,
      badgeEmoji: cached.badgeEmoji,
      badgeLabel: cached.badgeLabel,
      avatarDecoration: cached.avatarDecoration,
      profileEffect: cached.profileEffect,
      messageCard: cached.messageCard,
      callCard: cached.callCard,
      callCardMediaId: cached.callCardMediaId,
    } as UserProfileData;
  }
  render();
  if (userId !== uiContext.state.me?.id) {
    const started = presenceRevision();
    const appearanceStarted = profileAppearanceRevision();
    void (async () => {
      try {
        const data = await uiContext.httpClient.get<UserProfileData>(
          `/api/v1/users/${userId}`,
        );
        if (current()) {
          uiContext.state.userProfileData = applyAppearanceSnapshot(userId, applyPresenceSnapshot(userId, data, started), appearanceStarted);
          render();
        }
      } catch {
        /* 404/network — оставляем что было из кеша */
      }
    })();
  }
}

// H.10: модалка настроек воркспейса. Табы:
//   - Обзор: name (PATCH), slug (readonly), иконка (PUT/DELETE /avatar)
//   - Welcome: select text-канала (PUT /welcome-channel)
//   - Роли: shortcut к существующей workspaceRoles-модалке
//   - Удалить: danger-zone, только owner; typed-confirm + DELETE
export function openWorkspaceSettings(workspaceId: string): void {
  const ws = uiContext.state.workspaces.find((w) => w.id === workspaceId);
  if (!ws) return;
  uiContext.state.workspaceSettings = {
    workspaceId,
    tab: "overview",
    draftName: ws.name,
    saving: false,
    error: null,
    deleteTyped: "",
    draftWelcome: ws.welcomeChannelId ?? "",
  };
  uiContext.state.modal = "workspaceSettings";
  render();
}
