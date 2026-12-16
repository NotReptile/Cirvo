import { promptDialog } from "../dialogs";
import { describeError } from "../errors";
import { resolveUserPresence } from "../presence";
import { t } from "../i18n";
import { icon } from "../icons";
import { changesCopy } from "./settingsChanges";
import {
  INVITE_TTL_OPTIONS,
  inviteExpiryLabel,
  isInviteExpired,
} from "../invites";
import { requestRender as render } from "../runtime";
import { uiContext } from "../state";
import type {
  Channel,
  ChannelCategory,
  DMItem,
  FriendsTab,
  Invite,
  Workspace,
} from "../types";
import { formatTimeSmart } from "../util/format";
import { escapeHtml } from "../util/html";
import { authorBadge, authorColorStyle } from "./callView";
import { slowModeRemainingSec } from "./composer";
import { loadDraft } from "./helpers";
import { canDeleteThread } from "./threadDelete";
import { isChannelMuted, notificationTitle, notificationWorkspace, renderPinsPopup } from "./loaders";
import {
  renderJumpToUnread,
  renderPendingUploads,
  renderReplyBar,
} from "./messageView";
import { presenceDotClass, renderAvatar } from "./shell";
import { resolveVoiceAppearance } from "./profileAppearance";
import { musicAvatar } from "./musicIdentity";
import { isVoiceSpeaking } from "./speaking";
import { voiceDragAttributes } from "./voiceParticipantDrag";
import { renderVoiceChannelView, voiceAudioBadges } from "./voiceView";
import { canChannel, canWorkspace } from "./capabilities";
import { compareCategories, insertCreatedCategory } from "./channelCollection";
import { channelAgeBadge, needsChannelAgeConfirmation } from "./channelAge";
import { loadingRows, workspaceLoading } from "./workspaceNavigation";
import { membersById } from "./indexes";

export function renderEmpty(): string {
  if (workspaceLoading()) return `<div class="workspace-skeleton" role="status" aria-label="${t("common.loading")}">${loadingRows()}</div>`;
  if (uiContext.state.workspaces.length === 0) {
    return `
      <div class="empty">
        <p>${t("chat.ui.noWorkspaces")}</p>
        <p>${t("chat.ui.createOrJoin")}</p>
      </div>
    `;
  }
  return `<div class="empty"><p>${t("chat.ui.chooseChannel")}</p></div>`;
}

// J.5: рендер sidebar'а каналов. Каналы группируются по `categoryId`;
// orphans (NULL category_id) идут в специальном блоке «Без категории» сверху,
// если они есть. Заголовок ws-уровневой «+» создаёт новую категорию.
export function renderChannelsBlock(): string {
  if (workspaceLoading()) return loadingRows(4);
  const ws = uiContext.state.workspaces.find(
    (w) => w.id === uiContext.state.selectedWorkspaceId,
  );
  const canManage = !!ws && canWorkspace("channel.update", ws.id);
  const categories = [...uiContext.state.categories].sort(compareCategories);
  const channelsByCat = new Map<string | null, Channel[]>();
  // Wave 8: архивные каналы не участвуют в категориях — копятся в отдельный
  // сворачиваемый блок внизу sidebar'а.
  const archived: Channel[] = [];
  for (const ch of uiContext.state.channels) {
    // Wave 9: треды (посты форума) в sidebar не показываются — до них
    // добираются через форум-вью родительского канала.
    if (ch.kind === "thread") continue;
    if (ch.archivedAt) {
      archived.push(ch);
      continue;
    }
    const key = ch.categoryId ?? null;
    const list = channelsByCat.get(key) ?? [];
    list.push(ch);
    channelsByCat.set(key, list);
  }
  for (const list of channelsByCat.values()) {
    list.sort(
      (a, b) => a.position - b.position || a.name.localeCompare(b.name),
    );
  }
  const orphanChannels = channelsByCat.get(null) ?? [];
  const orphanBlock =
    orphanChannels.length > 0
      ? renderChannelCategory(null, t("chat.ui.noCategory"), orphanChannels, canManage)
      : "";
  const catBlocks = categories
    .map((cat) =>
      renderChannelCategory(
        cat,
        cat.name,
        channelsByCat.get(cat.id) ?? [],
        canManage,
      ),
    )
    .join("");
  // J.5: «+ Категория» и «+ Канал»-orphan переехали в workspace-dropdown
  // под заголовком ch-panel — sidebar остаётся чистым.
  return `
    ${orphanBlock}
    ${catBlocks}
    ${renderArchivedBlock(archived, canManage)}
  `;
}

export function isArchiveCollapsed(): boolean {
  try {
    return localStorage.getItem(uiContext.ARCHIVE_COLLAPSED_KEY) !== "0";
  } catch {
    return true;
  }
}

export function renderArchivedBlock(
  archived: Channel[],
  canManage: boolean,
): string {
  if (archived.length === 0) return "";
  archived.sort(
    (a, b) => a.position - b.position || a.name.localeCompare(b.name),
  );
  const collapsed = isArchiveCollapsed();
  const visible = collapsed
    ? archived.filter((c) => c.id === uiContext.state.selectedChannelId)
    : archived;
  const items = visible
    .map((ch) => {
      const cls = ch.id === uiContext.state.selectedChannelId ? "active" : "";
      const actions = canManage
        ? `<span class="channel-item-actions">
             <button class="ghost channel-item-settings" data-ch-settings="${escapeHtml(ch.id)}" data-tooltip="${t("chat.ui.channelSettings")}" aria-label="${t("chat.ui.channelSettings")}">${icon("settings")}</button>
           </span>`
        : "";
      return `
        <li class="${cls} archived" data-ch="${escapeHtml(ch.id)}">
          <span class="channel-prefix">${channelPrefix(ch)}</span>
          <span class="channel-name"${ch.nameColor ? ` style="--channel-tint:${escapeHtml(ch.nameColor)}"` : ""}>${escapeHtml(ch.name)}</span>
          ${channelAgeBadge(ch)}
          ${actions}
        </li>
      `;
    })
    .join("");
  return `
    <div class="section-title ch-category-title ${collapsed ? "collapsed" : ""}">
      <button class="ch-category-toggle" data-archive-collapse>
        <span class="ch-category-label">${t("sidebar.archive")} · ${archived.length}</span>
        <span class="ch-category-glyph">${collapsed ? "▸" : "▾"}</span>
      </button>
    </div>
    <ul class="channel-list channel-list-archived">${items}</ul>
  `;
}

export function renderChannelCategory(
  category: ChannelCategory | null,
  title: string,
  channels: Channel[],
  canManage: boolean,
): string {
  // J.6: свёрнутая категория показывает только заголовок + активный канал
  // (чтобы юзера не выкинуло из контекста).
  const catId = category?.id ?? null;
  const isCollapsed =
    catId !== null && uiContext.state.collapsedCategories.has(catId);
  const visibleChannels = isCollapsed
    ? channels.filter((c) => c.id === uiContext.state.selectedChannelId)
    : channels;
  // Для orphan-блока «+ канал» создаёт без категории; для категории — внутри неё.
  const createDataAttr = category
    ? `data-create-in-category="${escapeHtml(category.id)}"`
    : `data-create-orphan="1"`;
  const addBtn = canManage
    ? `<button class="ghost ch-category-add" ${createDataAttr} data-tooltip="${t("chat.ui.createChannel")}" aria-label="${t("chat.ui.createChannel")}">${icon("plus")}</button>`
    : "";
  // ⚙ для управления самой категорией (rename/delete) — только для реальных
  // (не orphan) категорий и canManage.
  const settingsBtn =
    canManage && category
      ? `<button class="ghost ch-category-settings" data-category-id="${escapeHtml(category.id)}" data-tooltip="${t("chat.ui.manageCategory")}" aria-label="${t("chat.ui.manageCategory")}">${icon("settings")}</button>`
      : "";
  const collapseAttr = category
    ? `data-category-collapse="${escapeHtml(category.id)}"`
    : "";
  const collapseGlyph = category ? (isCollapsed ? "▸" : "▾") : "";
  const items = visibleChannels
    .map((ch) => {
      const muted = isChannelMuted(ch.id);
      const unread = muted ? 0 : uiContext.state.unread[ch.id] ?? 0;
      const cls = [
        ch.id === uiContext.state.selectedChannelId ? "active" : "",
        unread > 0 ? "has-unread" : "",
        muted ? "muted" : "",
      ]
        .filter(Boolean)
        .join(" ");
      const badge =
        unread > 0
          ? `<span class="unread-badge">${unread > 99 ? "99+" : unread}</span>`
          : "";
      const inlineList =
        ch.kind === "voice" ? renderVoiceInlineParticipants(ch.id) : "";
      const actions = canManage
        ? `<span class="channel-item-actions">
             <button class="ghost channel-item-settings" data-ch-settings="${escapeHtml(ch.id)}" data-tooltip="${t("chat.ui.channelSettings")}" aria-label="${t("chat.ui.channelSettings")}">${icon("settings")}</button>
           </span>`
        : "";
      return `
        <li class="${cls}" data-ch="${escapeHtml(ch.id)}" data-cat-id="${escapeHtml(catId ?? "")}"${ch.kind === "voice" && !ch.archivedAt ? ' data-voice-drop' : ""}${canManage ? ' draggable="true"' : ""}>
          <span class="channel-prefix">${channelPrefix(ch)}</span>
          <span class="channel-name"${ch.nameColor ? ` style="--channel-tint:${escapeHtml(ch.nameColor)}"` : ""}>${escapeHtml(ch.name)}</span>
          ${channelAgeBadge(ch)}
          ${badge}
          ${actions}
        </li>
        ${inlineList}
      `;
    })
    .join("");
  // Заголовок: для категорий — кликабельный (toggle collapse), для orphan — статичный.
  // Glyph справа от названия (Discord-pattern), label прижат к левому краю и
  // обрезается ellipsis'ом если не влезает в одну строку.
  const titleEl = category
    ? `<button class="ch-category-toggle" ${collapseAttr}>
         <span class="ch-category-label">${escapeHtml(title)}</span>
         <span class="ch-category-glyph">${collapseGlyph}</span>
       </button>`
    : `<span class="ch-category-label">${escapeHtml(title)}</span>`;
  // J.5(a): категория drag-reorder. Только реальные категории (не orphan).
  const dragAttrs =
    category && canManage
      ? ` draggable="true" data-cat-drag="${escapeHtml(category.id)}"`
      : "";
  return `
    <div class="section-title ch-category-title ${isCollapsed ? "collapsed" : ""}"${dragAttrs}>
      ${titleEl}
      <span class="ch-category-actions">
        ${addBtn}
        ${settingsBtn}
      </span>
    </div>
    <ul class="channel-list">${items}</ul>
  `;
}

// Discord-style: участники voice-канала видны прямо в sidebar под названием.
// Используем живой список активной комнаты и загруженные списки остальных.
export function renderVoiceInlineParticipants(channelId: string): string {
  const voice = uiContext.state.voiceSnapshot;
  type P = {
    sessionId: string;
    userId: string;
    membershipId?: string;
    bot?: string;
    username?: string;
    displayName?: string;
    screenSharing?: boolean;
    cameraOn?: boolean;
  };
  let participants: P[] = [];
  const joined = voice?.channelId === channelId;
  const selfSessionId = joined ? voice.selfSessionId : null;
  if (joined) {
    participants = voice.participants;
  } else {
    participants = uiContext.state.voicePeekAll[channelId] ?? [];
  }
  if (participants.length === 0) return "";
  const items = participants
    .map((p) => {
      const { appearance, name } = resolveVoiceAppearance(p);
      const isSelf = selfSessionId !== null && p.sessionId === selfSessionId;
      const live = joined && (!!p.screenSharing || (isSelf && !!voice?.screenSharing));
      const camera = joined && (isSelf ? !!voice?.cameraOn : !!p.cameraOn);
      const speaking = joined && isVoiceSpeaking(p.sessionId);
      const audio = voiceAudioBadges(p, isSelf);
      const video = (live ? `<span class="voice-inline-live" role="img" aria-label="${t("voice.live")}" data-tooltip="${t("voice.live")}">${icon("screen", {size: 14})}</span>` : "")
        + (camera ? `<span class="voice-inline-camera" role="img" aria-label="${t("voice.camera.active")}" data-tooltip="${t("voice.camera.active")}">${icon("camera", {size: 14})}</span>` : "");
      const identity = `
        ${p.bot === "music" ? musicAvatar(24) : renderAvatar({
          avatarMediaId: appearance.avatarMediaId,
          fallbackText: name,
          sizePx: 24,
          decoration: p.bot ? undefined : appearance.avatarDecoration,
        })}
        <span class="voice-inline-name"${p.bot === "music" ? " data-music-name" : p.bot ? "" : authorColorStyle(p.userId, appearance)}>${escapeHtml(name)}</span>
        ${p.bot ? "" : authorBadge(p.userId, appearance)}`;
      return `
        <li class="voice-inline-participant${isSelf ? " self" : ""}${speaking ? " speaking" : ""}" data-voice-inline-session="${escapeHtml(p.sessionId)}" data-voice-user="${escapeHtml(p.userId)}"${p.bot ? ' tabindex="0"' : ""}${voiceDragAttributes(p, channelId, isSelf)}>
          ${p.bot && p.bot !== "music" ? identity : `<button type="button" class="voice-inline-profile" data-profile-user="${escapeHtml(p.userId)}" aria-label="${escapeHtml(t("menu.profile"))} ${escapeHtml(name)}">${identity}</button>`}
          ${p.bot === "music" ? `<span class="voice-music-playing" role="img" aria-label="${t("voice.music.playing")}" data-tooltip="${t("voice.music.playing")}">${icon("music", { size: 14 })}</span>` : ""}
          ${audio || video ? `<span class="voice-inline-signals">
            ${audio ? `<span class="voice-inline-audio">${audio}</span>` : ""}
            ${video ? `<span class="voice-inline-video">${video}</span>` : ""}
          </span>` : ""}
        </li>
      `;
    })
    .join("");
  return `<ul class="voice-inline-list">${items}</ul>`;
}

// G.8: список DM в ch-panel-body (заменяет renderChannelsBlock в dm-mode).
export function renderDMSidebarList(): string {
  if (uiContext.state.dmsLoading && uiContext.state.dms.length === 0) {
    return `<div class="ch-panel-empty">${t("common.loading")}</div>`;
  }
  const items = [...uiContext.state.dms]
    .sort((a, b) => {
      const at = a.lastMessageAt ?? a.createdAt;
      const bt = b.lastMessageAt ?? b.createdAt;
      return bt.localeCompare(at);
    })
    .map((d) => {
      const active =
        d.channelId === uiContext.state.selectedChannelId ? " active" : "";
      const unread = d.unreadCount > 0 ? ` has-unread` : "";
      const muted = isChannelMuted(d.channelId) ? " muted" : "";
      const name = d.peer.displayName || d.peer.username;
      const badge =
        d.unreadCount > 0
          ? `<span class="unread-badge">${d.unreadCount > 99 ? "99+" : d.unreadCount}</span>`
          : "";
      const presence = resolveUserPresence(d.peer.userId, d.peer);
      const effMode = presence.mode;
      return `
        <li class="dm-item${active}${unread}${muted}" data-dm="${escapeHtml(d.channelId)}">
          <span class="dm-item-avatar">
            ${renderAvatar({
              avatarMediaId: d.peer.avatarMediaId,
              fallbackText: name,
              sizePx: 28,
            })}
            <span class="presence-dot ${presenceDotClass(effMode)}"></span>
          </span>
          <span class="dm-item-body">
            <span class="dm-item-name">${escapeHtml(name)}</span>
            ${presence.customStatus ? `<span class="dm-item-sub">${escapeHtml(presence.customStatus)}</span>` : ""}
          </span>
          ${badge}
          <button class="ghost dm-item-close" data-dm-close="${escapeHtml(d.channelId)}" data-tooltip="${t("chat.ui.hideConversation")}" aria-label="${t("chat.ui.hide")}">${icon("x", { size: 14 })}</button>
        </li>
      `;
    })
    .join("");
  return `
    <div class="section-title dm-list-title">
      <span>${t("chat.ui.dmSection")}</span>
      <button id="dm-find-btn" class="ghost ch-category-add" data-tooltip="${t("chat.ui.findConversation")}" aria-label="${t("chat.ui.find")}">${icon("plus")}</button>
    </div>
    ${
      uiContext.state.dms.length === 0
        ? `<div class="ch-panel-empty">${t("chat.ui.noConversations")}</div>`
        : `<ul class="dm-list">${items}</ul>`
    }
  `;
}

export function renderFriendsSection(): string {
  const { friendAddOpen, friendAddPending, friendAddError, friendAddOk } = uiContext.state;
  const tab = uiContext.state.friendsTab;
  const accepted = uiContext.state.friends.filter(
    (f) => f.status === "accepted",
  );
  const pending = uiContext.state.friends.filter(
    (f) => f.status === "pending_in" || f.status === "pending_out",
  );
  const pendingIn = uiContext.state.friends.filter(
    (f) => f.status === "pending_in",
  );
  const blocked = uiContext.state.friends.filter((f) => f.status === "blocked");
  const list =
    tab === "all"
      ? accepted
      : tab === "online"
        ? accepted.filter((f) => resolveUserPresence(f.userId, f).online)
        : tab === "pending"
          ? pending
          : blocked;

  const tabBtn = (id: FriendsTab, label: string, count?: number) => `
    <button class="friends-tab${tab === id ? " active" : ""}" data-friends-tab="${id}" aria-pressed="${tab === id}">
      ${label}${count ? ` <span class="friends-tab-badge">${count}</span>` : ""}
    </button>`;

  const rows =
    list.length === 0
      ? `<div class="friends-empty">${
          tab === "pending"
            ? t("friends.empty.pending")
            : tab === "blocked"
              ? t("friends.empty.blocked")
              : tab === "online"
                ? t("friends.empty.online")
                : t("friends.empty.all")
        }</div>`
      : `<ul class="friends-list">${list
          .map((f) => {
            const name = f.displayName || f.username;
            const presence = resolveUserPresence(f.userId, f);
            const effMode = presence.mode;
            const sub =
              f.status === "pending_in"
                ? t("friends.sub.pending_in")
                : f.status === "pending_out"
                  ? t("friends.sub.pending_out")
                  : f.status === "blocked"
                    ? t("friends.sub.blocked")
                    : presence.customStatus || "@" + f.username;
            const actions =
              f.status === "pending_in"
                ? `<button class="friends-act ok" data-friend-accept="${escapeHtml(f.userId)}" data-tooltip="${t("friends.accept")}">✓</button>
               <button class="friends-act danger" data-friend-remove="${escapeHtml(f.userId)}" data-tooltip="${t("friends.decline")}">✕</button>`
                : f.status === "pending_out"
                  ? `<button class="friends-act danger" data-friend-remove="${escapeHtml(f.userId)}" data-tooltip="${t("friends.cancel_request")}">✕</button>`
                  : f.status === "blocked"
                    ? `<button class="friends-act" data-friend-unblock="${escapeHtml(f.userId)}">${t("friends.unblock")}</button>`
                    : `<button class="friends-act" data-friend-msg="${escapeHtml(f.userId)}" data-tooltip="${t("friends.message")}">${icon("reply", { size: 16 })}</button>
                   <button class="friends-act danger" data-friend-remove-confirm="${escapeHtml(f.userId)}" data-tooltip="${t("friends.remove")}">✕</button>`;
            return `
          <li class="friends-row" data-friend-profile="${escapeHtml(f.userId)}">
            <button class="dm-home-avatar profile-avatar-button" data-profile-user="${escapeHtml(f.userId)}" aria-label="${t("chat.ui.profileOf", { name: escapeHtml(name) })}">
              ${renderAvatar({ avatarMediaId: f.avatarMediaId, fallbackText: name, sizePx: 36 })}
              ${f.status === "blocked" ? "" : `<span class="presence-dot ${presenceDotClass(effMode)}"></span>`}
            </button>
            <span class="friends-row-body">
              <button class="friends-row-name profile-name-button" data-profile-user="${escapeHtml(f.userId)}">${escapeHtml(name)}</button>
              <span class="friends-row-sub">${escapeHtml(sub)}</span>
            </span>
            <span class="friends-row-actions">${actions}</span>
          </li>`;
          })
          .join("")}</ul>`;

  return `
    <section class="friends-section">
      <header class="friends-heading">
        <h3>${t("dm.friends")}</h3>
        <button type="button" class="ghost" id="friend-add-toggle" aria-controls="friend-add-panel" aria-expanded="${friendAddOpen}">
          <span aria-hidden="${friendAddOpen}">${icon("user-plus", {size:16})}${t("dm.addFriend")}</span>
          <span aria-hidden="${!friendAddOpen}">${icon("x", {size:16})}${t("common.close")}</span>
        </button>
      </header>
      <div id="friend-add-panel"${friendAddOpen ? "" : " hidden"}>
        <form id="friend-add-form" class="dm-home-find" aria-busy="${friendAddPending}">
          <input id="friend-add-input" name="username" aria-label="${t("friends.login")}" placeholder="${t("friends.add_placeholder")}"
            autocomplete="off" autocapitalize="none" spellcheck="false" maxlength="65" ${friendAddPending ? "readonly" : ""}
            aria-invalid="${!!friendAddError}" aria-describedby="friend-add-feedback" />
          <button type="submit" class="primary" ${friendAddPending ? "disabled" : ""}>${t("friends.send_request")}</button>
        </form>
        <div id="friend-add-feedback" role="status" class="${friendAddError ? "dm-home-error" : "friends-ok"}">${escapeHtml(friendAddError || friendAddOk || "")}</div>
      </div>
      <div class="friends-tabs">
        ${tabBtn("all", t("friends.tab.all"))}
        ${tabBtn("online", t("members.online"))}
        ${tabBtn("pending", t("friends.tab.pending"), pendingIn.length)}
        ${tabBtn("blocked", t("friends.tab.blocked"))}
      </div>
      ${uiContext.state.friendsLoading && uiContext.state.friends.length === 0 ? `<div class="friends-empty">${t("common.loading")}</div>` : rows}
    </section>
  `;
}

export function renderDMHome(): string {
  const errBlock = uiContext.state.dmFindError
    ? `<div class="dm-home-error">${escapeHtml(uiContext.state.dmFindError)}</div>`
    : "";
  const activity = uiContext.state.notifications.filter(n => !n.readAt && !notificationWorkspace(n));
  return `
    <div class="dm-home">
      <header class="dm-home-header">
        <h2>${t("dm.home.title")}</h2>
        <form id="dm-find-form" class="dm-home-find">
          <input id="dm-find-input"
                 name="query"
                 aria-label="${t("dm.home.find_placeholder")}"
                 placeholder="${t("dm.home.find_placeholder")}"
                 autocomplete="off"
                 autocapitalize="none" spellcheck="false" maxlength="65"
                 value="${escapeHtml(uiContext.state.dmFindQuery)}" />
          <button type="submit" class="primary" ${uiContext.state.dmOpening ? "disabled" : ""}>${uiContext.state.dmOpening ? "…" : t("dm.home.open")}</button>
        </form>
        ${errBlock}
      </header>
      ${activity.length ? `<section class="dm-activity"><h3>${t("dm.activity")}</h3>
        ${activity.map(n => `<button class="dm-event" data-personal-event="${escapeHtml(n.id)}">
          ${icon(n.kind === "call_incoming" ? "phone-incoming" : "users", {size:16})}
          <span>${escapeHtml(notificationTitle(n))}</span><time>${escapeHtml(formatTimeSmart(n.createdAt))}</time>
        </button>`).join("")}</section>` : ""}
      ${renderFriendsSection()}
    </div>
  `;
}

// G.8: рендер DM-канала. Использует ту же машинерию (message-list +
// composer + reply-bar + mention-popup), что и обычный text-канал, но с
// собственным header'ом (peer avatar + name + online-dot, без settings).
// canSend всегда true — DM-канал всегда принимает сообщения.
export function renderDMChannelView(dm: DMItem): string {
  const attachments = uiContext.state.attachmentDrafts.get(dm.channelId);
  const uploading = (attachments?.uploading ?? 0) > 0;
  const name = dm.peer.displayName || dm.peer.username;
  const presence = resolveUserPresence(dm.peer.userId, dm.peer);
  const effMode = presence.mode;
  const sub = presence.customStatus || "@" + dm.peer.username;
  return `
    <header class="channel-header dm-channel-header">
      <div class="dm-header-info">
        <button class="dm-header-avatar profile-avatar-button" data-profile-user="${escapeHtml(dm.peer.userId)}" aria-label="${t("chat.ui.profileOf", { name: escapeHtml(name) })}">
          ${renderAvatar({ avatarMediaId: dm.peer.avatarMediaId, fallbackText: name, sizePx: 36 })}
          <span class="presence-dot ${presenceDotClass(effMode)}"></span>
        </button>
        <div>
          <h2><button class="profile-name-button" data-profile-user="${escapeHtml(dm.peer.userId)}">${escapeHtml(name)}</button></h2>
          <div class="topic">${escapeHtml(sub)}</div>
        </div>
      </div>
      <div class="channel-header-actions">
        <button id="dm-call" class="ghost" data-user-id="${escapeHtml(dm.peer.userId)}" data-tooltip="${t("menu.call")}" aria-label="${t("menu.call")}">${icon("phone")}</button>
        <button id="open-pins" class="ghost${uiContext.state.pinsPopupOpen ? " active" : ""}" aria-expanded="${uiContext.state.pinsPopupOpen}" aria-haspopup="dialog" data-tooltip="${t("header.pins")}" aria-label="${t("header.pins")}">${icon("pin")}</button>
      </div>
      <div id="region-pins">${uiContext.state.pinsPopupOpen && uiContext.state.channelPinsChannelId === dm.channelId ? renderPinsPopup() : ""}</div>
    </header>
    <div id="drop-zone" class="drop-zone" hidden>
      <div class="drop-zone-inner">${t("chat.dropzone")}</div>
    </div>
    <div id="sticky-date" class="sticky-date" hidden></div>
    <div id="message-list" class="message-list"></div>
    ${renderJumpToUnread()}
    ${renderPendingUploads(attachments?.uploads)}
    ${renderReplyBar()}
    <div id="mention-popup" class="mention-popup" hidden></div>
    <div id="slash-popup" class="mention-popup" hidden></div>
    <div id="typing-line" class="typing-line" role="status" aria-live="polite"></div>
    <form id="send-form" class="send-form">
      <label class="attach-btn" data-tooltip="${t("chat.composer.attach", { max: uiContext.MAX_ATTACHMENTS })}">
        ${icon("paperclip")}
        <input type="file" id="attach-input" multiple hidden />
      </label>
      <div class="composer-field">
      <textarea
        name="body"
        rows="1"
        data-composer-channel="${escapeHtml(dm.channelId)}"
        autocomplete="off"
        placeholder="${t("dm.composer.message_for", { name: escapeHtml(name) })}"
      >
${escapeHtml(loadDraft(dm.channelId))}</textarea>
      <div class="composer-mentions" aria-hidden="true" hidden></div>
      </div>
      <div class="composer-actions">
        <button type="button" id="composer-emoji" class="composer-emoji-btn" data-tooltip="${t("chat.composer.emoji")}">${icon("smile", { size: 18 })}</button>
        <button type="submit" aria-label="${t("chat.send.action")}" ${uploading ? "disabled" : ""}>${uploading ? "…" : icon("send", { size: 17 })}</button>
      </div>
    </form>
  `;
}

// K.7: единый стиль иконок каналов. Возвращает безопасный HTML с SVG —
// `currentColor`, контролируется через `.channel-prefix` в CSS. Приватный
// канал перебивает kind — поверх base-иконки (text/voice) накладываем
// маленький lock-overlay, чтобы юзер видел и тип канала, и его приватность
// (раньше lock полностью замещал kind — путало). DM-каналы рендерятся
// отдельным компонентом, channelPrefix к ним не применяется.
export function channelPrefix(ch: Channel): string {
  const base =
    ch.kind === "voice"
      ? icon("channel-voice", { size: 16, className: "channel-icon" })
      : ch.kind === "forum"
        ? icon("channel-forum", { size: 16, className: "channel-icon" })
        : icon("channel-text", { size: 16, className: "channel-icon" });
  if (!ch.isPrivate) return base;
  // Lock-overlay 10x10 поверх правого нижнего угла base-иконки.
  return `<span class="channel-icon-stack">${base}<span class="channel-icon-lock">${icon("lock", { size: 10 })}</span></span>`;
}

// J.5: dropdown под ch-panel-header'ом. Discord-style меню для управления
// воркспейсом — Пригласить (открывает invites-модалку), Настройки сервера,
// Создать канал, Создать категорию. Все эти действия раньше лежали
// раздельно в sidebar; теперь сгруппированы по верхнему правому глифу.
export async function createCategoryFlow(wsId: string): Promise<void> {
  const client = uiContext.httpClient;
  const sessionId = client.getTokens()?.sessionId;
  const active = () => uiContext.state.selectedWorkspaceId === wsId &&
    client === uiContext.httpClient && sessionId === client.getTokens()?.sessionId;
  const raw = await promptDialog({
    title: t("chat.ui.newCategory"),
    label: t("pw.name.ph"),
    placeholder: t("chat.ui.categoryExample"),
  });
  const name = raw?.trim();
  if (!name || !active()) return;
  try {
    const cat = await client.post<ChannelCategory>(
      `/api/v1/workspaces/${wsId}/categories`,
      { name },
    );
    if (active() && insertCreatedCategory(uiContext.state, cat)) render();
  } catch (err) {
    if (!active()) return;
    uiContext.state.status = describeError(err);
    render();
  }
}

export function renderWorkspaceHeaderMenu(
  ws: Workspace,
  canManage: boolean,
): string {
  const isOwnerOrAdmin = canWorkspace("workspace.update", ws.id);
  return `
    <div class="ws-menu" role="menu">
      ${canWorkspace("invite.manage", ws.id) ? `<button class="ws-menu-item" data-ws-menu="invite">${icon("plus", { size: 14 })}<span>${t("menu.invite")}</span></button>` : ""}
      ${isOwnerOrAdmin ? `<button class="ws-menu-item" data-ws-menu="settings">${icon("settings", { size: 14 })}<span>${t("chat.ui.serverSettings")}</span></button>` : ""}
      ${canWorkspace("channel.create", ws.id) ? `<button class="ws-menu-item" data-ws-menu="create-channel">${icon("channel-text", { size: 14 })}<span>${t("chat.ui.createChannel")}</span></button>` : ""}
      ${canWorkspace("channel.update", ws.id) ? `<button class="ws-menu-item" data-ws-menu="create-category">${icon("plus", { size: 14 })}<span>${t("chat.ui.createCategory")}</span></button>` : ""}
      ${uiContext.state.me?.isRoot ? `<button class="ws-menu-item ws-menu-admin" id="open-admin" data-ws-menu="admin">${icon("shield", {size:14})}<span>${t("modal.admin")}</span></button>` : ""}
    </div>
  `;
}

export function renderInviteRow(i: Invite): string {
  const { me, workspaces, selectedWorkspaceId, channels } = uiContext.state;
  const author = i.createdBy && (i.createdBy === me?.id ? me : membersById().get(i.createdBy));
  const name = author && (author.displayName || author.username);
  const channel = i.channelId && channels.find(c => c.id === i.channelId);
  const scope = i.channelId ? channel ? "#" + channel.name : t("workspace.currentChannelUnavailable") :
    workspaces.find(ws => ws.id === selectedWorkspaceId)?.name;
  const expiry = inviteExpiryLabel(i.expiresAt) || t("chat.ui.noExpiry");
  const expired = isInviteExpired(i.expiresAt);
  const spent = i.maxUses > 0 && i.usedCount >= i.maxUses;
  const uses = t(i.maxUses > 0 ? "workspace.inviteUses" : "workspace.inviteUsesOpen", {used: i.usedCount, total: i.maxUses});
  return `
    <li data-invite="${escapeHtml(i.id)}"${expired || spent ? ` class="invite-expired"` : ""}>
      <div class="ws-invite-author">
        ${author && name ? renderAvatar({avatarMediaId: author.avatarMediaId, fallbackText: name, sizePx: 32}) :
          `<span class="ws-invite-glyph">${icon(channel ? "channel-text" : "mail", {size: 16})}</span>`}
        <div>
          <strong data-tooltip="${escapeHtml(name || scope || "")}">${escapeHtml(name || scope || "")}</strong>
          ${name && scope ? `<small data-tooltip="${escapeHtml(scope)}">${escapeHtml(scope)}</small>` : ""}
        </div>
      </div>
      <code class="invite-code">${escapeHtml(i.code)}</code>
      <span class="invite-meta ws-invite-uses" data-tooltip="${uses}">${icon("users", {size: 14})}
        <span aria-label="${uses}">${i.usedCount} / ${i.maxUses ? i.maxUses : "∞"}</span>
      </span>
      <span class="invite-meta ws-invite-expiry">${spent ? t("workspace.inviteConsumed") : escapeHtml(expiry)}</span>
      <button type="button" class="ghost invite-copy" data-code="${escapeHtml(i.code)}" aria-label="${t("chat.ui.copyInvite")}" data-tooltip="${t("chat.ui.copyInvite")}">${icon("copy", { size: 16 })}</button>
      <button type="button" class="ghost invite-revoke" data-invite="${escapeHtml(i.id)}" aria-label="${t("chat.ui.revoke")}" data-tooltip="${t("chat.ui.revoke")}">${icon("trash", { size: 16 })}</button>
    </li>
  `;
}

export function renderInviteTtlSelect(): string {
  return `<select name="ttl" aria-label="${t("chat.ui.expires")}">${INVITE_TTL_OPTIONS.map(
    (o) => `<option value="${o.value}">${t(o.labelKey)}</option>`,
  ).join("")}</select>`;
}

export function renderInvitePanel(channelId?: string): string {
  const copy = changesCopy();
  const { selectedWorkspaceId, invites, invitesLoading, invitesError } = uiContext.state;
  const rows = invites.filter(i => !i.revokedAt && (!i.workspaceId || i.workspaceId === selectedWorkspaceId) &&
    (!channelId || i.channelId === channelId));
  const content = () => {
    if (invitesLoading) return `<div class="invites-empty" role="status">${t("common.loading")}</div>`;
    if (invitesError) return `<div class="ws-invite-error" role="alert">${escapeHtml(invitesError)}
      <button type="button" id="invite-retry" class="ghost">${t("common.retry")}</button></div>`;
    if (!rows.length) return `<div class="invites-empty">${icon("mail", {size: 21})}
      ${t(channelId ? "channel.noInvites" : "chat.ui.noInvites")}</div>`;
    return `<ul class="invite-list" aria-label="${t("modal.invites")}">${rows.map(renderInviteRow).join("")}</ul>`;
  };
  return `<div class="invite-panel ws-invite-panel">
    <form id="${channelId ? "cs-create-channel-invite" : "create-invite"}" class="new-invite"
          ${channelId ? `data-invite-channel="${escapeHtml(channelId)}"` : ""}>
      <h3>${icon("user-plus", {size: 17})}${t("management.newInvite")}</h3>
      <label class="cc-field"><span class="cc-field-label">${copy.uses}</span>
        <input name="maxUses" type="number" min="0" max="10000" placeholder="${copy.unlimited}" />
      </label>
      <label class="cc-field"><span class="cc-field-label">${copy.validity}</span>${renderInviteTtlSelect()}</label>
      <button type="submit" class="primary" aria-label="${t("chat.ui.createInvite")}" ${invitesLoading ? "disabled" : ""}>
        ${icon("plus", { size: 16 })}${t("chat.ui.create")}
      </button>
    </form>
    <div class="invite-feedback" role="status"></div>
    ${content()}
  </div>`;
}

export function renderInvitesModal(): string {
  const ws = uiContext.state.workspaces.find(w => w.id === uiContext.state.selectedWorkspaceId);
  return `<div class="modal-backdrop" data-modal-close>
    <div class="modal invites-modal" role="dialog" aria-labelledby="invites-heading">
      <div class="modal-header">
        <h3 id="invites-heading">${t("modal.invites")} · ${escapeHtml(ws?.name ?? "")}</h3>
        <button class="ghost modal-close-btn" data-modal-close aria-label="${t("common.close")}">${icon("x", {size: 18})}</button>
      </div>
      <div class="modal-body">${renderInvitePanel()}</div>
    </div>
  </div>`;
}

// Wave 9: форум-вью — карточки постов (title, автор, превью, счётчик,
// последняя активность), сортировка по активности приходит с сервера.
// Клик по карточке открывает тред обычным selectChannel().
export function renderForumView(channel: Channel): string {
  const isArchived = !!channel.archivedAt;
  const cards = uiContext.state.forumPosts
    .map((p) => {
      const authorName = p.authorDisplayName || p.authorUsername || "";
      const avatar = renderAvatar({
        avatarMediaId: p.authorAvatarId || undefined,
        fallbackText: authorName || p.title,
        sizePx: 28,
      });
      const count = p.messageCount > 99 ? "99+" : String(p.messageCount);
      return `
        <div class="forum-post-card" data-ch-open="${escapeHtml(p.id)}">
          <div class="forum-post-title">${escapeHtml(p.title)}</div>
          ${p.preview ? `<div class="forum-post-preview">${escapeHtml(p.preview)}</div>` : ""}
          <div class="forum-post-meta">
            ${avatar}
            ${authorName ? `<span class="forum-post-author">${escapeHtml(authorName)}</span>` : ""}
            <span class="forum-post-count">${icon("reply", { size: 13 })} ${count}</span>
            <span class="forum-post-activity">${escapeHtml(formatTimeSmart(p.lastActivityAt))}</span>
          </div>
        </div>
      `;
    })
    .join("");
  // Плейсхолдер только когда карточек нет: refresh с keepCurrent оставляет
  // старые карточки на месте до прихода свежего списка.
  const emptyBlock =
    uiContext.state.forumPosts.length > 0
      ? ""
      : uiContext.state.forumPostsLoading
        ? `<div class="forum-empty">${t("forum.loading")}</div>`
        : `<div class="forum-empty">
           <div class="forum-empty-title">${t("forum.empty.title")}</div>
           <div class="forum-empty-sub">${t("forum.empty.sub")}</div>
         </div>`;
  return `
    <header class="channel-header">
      <div class="channel-header-title">
        <h2>${channelPrefix(channel)}<span class="channel-header-name">${escapeHtml(channel.name)}</span></h2>
        ${channelAgeBadge(channel)}
        ${isArchived ? `<span class="channel-archived-badge">${t("chat.header.archived")}</span>` : ""}
        ${channel.topic ? `<span class="channel-header-sep">·</span><span class="channel-header-topic">${escapeHtml(channel.topic)}</span>` : ""}
      </div>
      <div class="channel-header-actions">
        ${isArchived ? "" : `<button id="forum-new-post" class="primary forum-new-post-btn">${icon("plus", { size: 14 })} ${t("forum.newPost")}</button>`}
      </div>
    </header>
    <div class="forum-post-list">
      ${cards}
      ${emptyBlock}
    </div>
  `;
}

export function renderChannelView(channel: Channel): string {
  if (needsChannelAgeConfirmation(channel)) {
    return `
      <div class="nsfw-gate">
        <div class="nsfw-gate-card">
          <h2>${t("chat.ui.ageRestricted")}</h2>
          <p>
            ${t("chat.ui.ageWarning", { name: escapeHtml(channel.name) })}
          </p>
          <div class="nsfw-gate-actions">
            <button id="nsfw-decline" class="ghost">${t("chat.ui.back")}</button>
            <button id="nsfw-accept" class="primary">${t("chat.ui.ageConfirm")}</button>
          </div>
        </div>
      </div>
    `;
  }
  if (channel.kind === "voice") return renderVoiceChannelView(channel);
  if (channel.kind === "forum") return renderForumView(channel);
  const attachments = uiContext.state.attachmentDrafts.get(channel.id);
  const uploading = (attachments?.uploading ?? 0) > 0;
  // Wave 8: архивный канал — read-only (бэк отдаст 403 на POST в любом случае).
  const isArchived = !!channel.archivedAt;
  // Wave 9: в тредах (постах форума) композер работает как в тексте.
  const canSend =
    (channel.kind === "text" || channel.kind === "thread") && !isArchived && canChannel("message.write", channel.id);
  const ws = uiContext.state.workspaces.find(
    (w) => w.id === channel.workspaceId,
  );
  const canModerate = !!ws && canWorkspace("audit.read", ws.id);
  // Wave 9/10: breadcrumb для треда — стрелка назад к родителю (форум или
  // text-канал для тредов на сообщениях).
  const parentForum =
    channel.kind === "thread" && channel.parentChannelId
      ? uiContext.state.channels.find((c) => c.id === channel.parentChannelId)
      : undefined;
  const backLabel =
    parentForum?.kind === "forum" ? t("forum.back") : t("thread.back");
  const breadcrumb = parentForum
    ? `<button class="ghost thread-back" data-ch-open="${escapeHtml(parentForum.id)}" data-tooltip="${backLabel}" aria-label="${backLabel}">${icon("reply", { size: 16 })}</button>
       <span class="thread-parent" data-ch-open="${escapeHtml(parentForum.id)}">${channelPrefix(parentForum)}<span class="thread-parent-name">${escapeHtml(parentForum.name)}</span></span>
       <span class="channel-header-sep">›</span>`
    : "";
  // J.1 + J.4: тема канала переехала на ту же строку, что и имя
  // (`# название · тема` с разделителем-точкой); ⚙ настроек канала
  // из header удалён — теперь на самом канале в sidebar при hover (J.2).
  // Порядок action-кнопок: 🔍 поиск → 📜 журнал → 👥 участники (rightmost).
  return `
    <header class="channel-header">
      <div class="channel-header-title">
        ${breadcrumb}
        <h2>${channelPrefix(channel)}<span class="channel-header-name">${escapeHtml(channel.name)}</span></h2>
        ${channelAgeBadge(channel)}
        ${isArchived ? `<span class="channel-archived-badge">${t("chat.header.archived")}</span>` : ""}
        ${channel.topic ? `<span class="channel-header-sep">·</span><span class="channel-header-topic">${escapeHtml(channel.topic)}</span>` : ""}
      </div>
      <div class="channel-header-actions">
        ${canDeleteThread(channel) ? `<button type="button" class="ghost" data-thread-delete="${escapeHtml(channel.id)}" data-tooltip="${t("thread.delete")}" aria-label="${t("thread.delete")}">${icon("trash")}</button>` : ""}
        <button id="open-pins" class="ghost${uiContext.state.pinsPopupOpen ? " active" : ""}" aria-expanded="${uiContext.state.pinsPopupOpen}" aria-haspopup="dialog" data-tooltip="${t("header.pins")}" aria-label="${t("header.pins")}">${icon("pin")}</button>
        <button id="open-search" class="ghost" data-tooltip="${t("header.search")}" aria-label="${t("modal.search")}">${icon("search")}</button>
        ${canModerate ? `<button id="open-audit" class="ghost" data-tooltip="${t("header.audit")}" aria-label="${t("header.audit")}">${icon("scroll")}</button>` : ""}
        <button id="toggle-member-sidebar" class="ghost" data-tooltip="${uiContext.state.memberSidebarOpen ? t("header.members.hide") : t("header.members.show")}" aria-label="${t("modal.members")}">${icon("users")}</button>
      </div>
      <div id="region-pins">${uiContext.state.pinsPopupOpen && uiContext.state.channelPinsChannelId === channel.id ? renderPinsPopup() : ""}</div>
    </header>
    ${
      canSend
        ? `<div id="drop-zone" class="drop-zone" hidden>
      <div class="drop-zone-inner">${t("chat.dropzone")}</div>
    </div>`
        : ""
    }
    <div id="sticky-date" class="sticky-date" hidden></div>
    <div id="message-list" class="message-list"></div>
    ${renderJumpToUnread()}
    ${renderPendingUploads(attachments?.uploads)}
    ${renderReplyBar()}
    <div id="mention-popup" class="mention-popup" hidden></div>
    <div id="channel-popup" class="mention-popup" hidden></div>
    <div id="slash-popup" class="mention-popup" hidden></div>
    <div id="typing-line" class="typing-line" role="status" aria-live="polite"></div>
    <form id="send-form" class="send-form">
      <label class="attach-btn ${canSend && canChannel("message.attach", channel.id) ? "" : "disabled"}" data-tooltip="${t("chat.composer.attach", { max: uiContext.MAX_ATTACHMENTS })}">
        ${icon("paperclip")}
        <input type="file" id="attach-input" multiple hidden ${canSend && canChannel("message.attach", channel.id) ? "" : "disabled"} />
      </label>
      <div class="composer-field">
      <textarea
        name="body"
        rows="1"
        data-composer-channel="${escapeHtml(channel.id)}"
        autocomplete="off"
        placeholder="${
          canSend
            ? slowModeRemainingSec(channel.id) > 0
              ? t("chat.composer.slowmode", {
                  sec: slowModeRemainingSec(channel.id),
                })
              : t("chat.composer.message_in", { name: channel.name })
            : isArchived
              ? t("chat.composer.archived")
              : t("chat.composer.readonly")
        }"
        ${canSend ? "" : "disabled"}
      >
${escapeHtml(canSend ? loadDraft(channel.id) : "")}</textarea>
      <div class="composer-mentions" aria-hidden="true" hidden></div>
      </div>
      <div class="composer-actions">
        ${channel.kind === "text" && canSend && canChannel("message.mention", channel.id) ? `<button type="button" id="composer-assistant" class="composer-emoji-btn" data-assistant-visible hidden aria-label="${t("chat.ui.askAssistant")}" data-tooltip="${t("chat.ui.askAssistant")}">${icon("composer-spark", { size: 18 })}</button>` : ""}
        <button type="button" id="composer-emoji" class="composer-emoji-btn" data-tooltip="${t("chat.composer.emoji")}" ${canSend ? "" : "disabled"}>${icon("smile", { size: 18 })}</button>
        <button type="submit" aria-label="${t("chat.send.action")}" ${canSend && !uploading && slowModeRemainingSec(channel.id) === 0 ? "" : "disabled"}>${uploading ? "…" : icon("send", { size: 17 })}</button>
      </div>
    </form>
  `;
}
