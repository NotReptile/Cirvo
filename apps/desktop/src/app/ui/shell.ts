import { roleDisplayName } from "../roleName";
import { isAvatarFrame } from "../profileCollections";
import { participantVolumes } from "../../call/participantVolumes";
export { renderMemberContextMenu as renderMemberMenu } from "./memberContextMenu";
import { assistantEnabled, assistantOnline } from "./assistantProfile";
import { botAvatarAttrs } from "./botArtwork";
import { icon } from "../icons";
import { bindEvent } from "../dom";
import { t } from "../i18n";
import { queueRender, requestRender as render } from "../runtime";
import { uiContext } from "../state";
import { resolvePresence, resolveUserPresence } from "../presence";
import type {
  AvatarOpts,
  Me,
  Member,
  PresenceMode,
  UserProfileData,
  WorkspaceRole,
} from "../types";
import { formatTimeSmartShort } from "../util/format";
import { escapeHtml } from "../util/html";
import { authorBadge, authorColorStyle, badgeHtml } from "./callView";
import { channelPrefix } from "./channelView";
import { dmsByPeer, membersById } from "./indexes";
import { isChannelMuted, isNotifLevel } from "./loaders";
import { applyAppearanceSnapshot, profileAppearanceRevision, resolveAuthorAppearance } from "./profileAppearance";
import { canWorkspace } from "./capabilities";

// Полиш-проход по свежему innerHTML: гасим браузерные артефакты нативных
// элементов, которые размечать в каждом шаблоне вручную слишком шумно.
export function polishNativeControls(root: ParentNode): void {
  // Спеллчек-подчёркивание уместно только там, где пишут прозу: композер
  // (input name="body") и textarea (bio, посты). Логины, поиск, url, emoji
  // подчёркиваются красным без смысла.
  for (const el of root.querySelectorAll<HTMLInputElement>("input")) {
    if (el.name === "body") continue;
    el.spellcheck = false;
  }
  // a11y: тултипы переехали из title в data-tooltip — иконочным кнопкам без
  // текста возвращаем accessible name.
  for (const el of root.querySelectorAll<HTMLElement>(
    "[data-tooltip]:not([aria-label])",
  )) {
    if (!el.textContent?.trim()) {
      el.setAttribute("aria-label", el.getAttribute("data-tooltip") ?? "");
    }
  }
  // Кастомному треку слайдера нужна стартовая позиция заливки.
  for (const el of root.querySelectorAll<HTMLInputElement>(
    'input[type="range"]',
  )) {
    setSliderFill(el);
  }
}

// Заливка прогресса слайдера: CSS-градиент трека читает --val в процентах.
export function setSliderFill(el: HTMLInputElement): void {
  const min = Number(el.min || 0);
  const max = Number(el.max || 100);
  const value = Number(el.value);
  const pct =
    max > min
      ? Math.min(100, Math.max(0, ((value - min) / (max - min)) * 100))
      : 0;
  // The thumb centre travels between half a thumb width and the opposite inset.
  el.style.setProperty("--val", `calc(${pct}% + ${8 - 16 * pct / 100}px)`);
}

export function installNativeGuards(): void {
  if (uiContext.nativeGuardsInstalled) return;
  uiContext.nativeGuardsInstalled = true;
  bindEvent(
    window,
    "contextmenu",
    (e) => {
      const target = e.target instanceof HTMLElement ? e.target : null;
      // В полях ввода нативное меню полезно: вставка, спеллчек-замены.
      if (target?.closest('input, textarea, [contenteditable="true"]')) return;
      // Выделенный текст: оставляем нативное «Копировать».
      const sel = window.getSelection();
      if (sel && !sel.isCollapsed && sel.toString().trim()) return;
      e.preventDefault();
    },
    "bind-136893",
  );
  bindEvent(
    window,
    "dragover",
    (e) => {
      if (e.target instanceof HTMLElement && e.target.closest("main.content"))
        return;
      if (
        e.defaultPrevented &&
        e.dataTransfer?.dropEffect === "move" &&
        (uiContext._dragId || uiContext._roleDragId ||
          (e.target instanceof HTMLElement && e.target.closest(".voice-drop-target")))
      ) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = "none";
    },
    "bind-137354",
  );
  bindEvent(
    window,
    "drop",
    (e) => {
      if (e.target instanceof HTMLElement && e.target.closest("main.content"))
        return;
      e.preventDefault();
    },
    "bind-137576",
  );
  // Живое обновление заливки слайдеров: войс-настройки меняют value без
  // render(), полиш-проход это не догоняет. document — чтобы достать и
  // слайдеры в диалогах вне rootEl.
  bindEvent(
    document,
    "input",
    (e) => {
      if (e.target instanceof HTMLInputElement && e.target.type === "range")
        setSliderFill(e.target);
    },
    "bind-137916",
  );
}

// Меню громкости ПКМ на участнике: «Голос» и «Звук стрима» (0–200%),
// у 1-к-1 звонка — один регулятор. Значения по userId, см. participantVolumes.
export function renderVoiceVolumeMenu(): string {
  const menu = uiContext.state.voiceVolumeMenu;
  if (!menu) return "";
  const row = (kind: string, label: string, value: number, hint = ""): string => {
    const pct = Math.round(value * 100);
    return `
      <div class="voice-volume-group">
        <div class="voice-volume-row">
          <span class="voice-volume-label">${label}</span>
          <span class="voice-volume-value">${pct}%</span>
        </div>
        <input type="range" min="0" max="200" step="1" value="${pct}"
          class="voice-volume-slider" data-volume-kind="${kind}" aria-label="${label}" />
        ${hint ? `<div class="voice-volume-hint">${hint}</div>` : ""}
      </div>`;
  };
  let body: string;
  if (menu.userId) {
    const p = uiContext.state.voiceSnapshot?.participants.find((x) => x.sessionId === menu.key);
    const sharing = !!p?.screenSharing;
    const hasScreenAudio = !!uiContext.voiceMgr.getRemoteAudioTracks(menu.key).screen;
    body =
      (menu.streamOnly ? "" : row("voice", t("volume.voice"), participantVolumes.get(menu.userId, "voice"))) +
      (sharing || menu.streamOnly
        ? row(
            "screen",
            t("volume.screen"),
            participantVolumes.get(menu.userId, "screen"),
            hasScreenAudio ? "" : t("volume.noScreenSound"),
          )
        : "");
  } else {
    body = row("call", t("chat.ui.volume"), uiContext.state.voiceVolumes[menu.key] ?? 1);
  }
  return `
    <div class="channel-menu-backdrop" data-voice-volume-close></div>
    <div class="voice-volume-menu" style="left:${menu.x}px;top:${menu.y}px;" role="menu">
      <div class="channel-menu-header">${escapeHtml(menu.label)}</div>
      ${body}
      <button class="channel-menu-item" data-voice-volume-reset>${t("chat.ui.reset")}</button>
    </div>
  `;
}

// H.8: цвет точки/метка для presence-mode. Для отсутствующего значения
// (старые серверы без миграции 21) считаем "online" если есть active
// session, иначе "offline" — поведение совпадает с pre-H.8.
export function presenceDotClass(
  mode: PresenceMode | undefined | null,
): string {
  switch (mode) {
    case "online":
      return "presence-online";
    case "idle":
      return "presence-idle";
    case "dnd":
      return "presence-dnd";
    case "invisible":
    case "offline":
      return "presence-offline";
    default:
      return "presence-online";
  }
}

export function presenceLabel(mode: PresenceMode | undefined | null): string {
  return t(`presence.mode.${mode ?? "online"}`);
}

export function privateStatusDuration(me: Me | null): string {
  if (!me || !me.presenceMode || me.presenceMode === "online" || me.presenceMode === "offline") return "";
  if (me.autoIdle) return t("presence.menu.automatic");
  if (!me.presenceExpiresAt || !Number.isFinite(Date.parse(me.presenceExpiresAt))) return "";
  return t("presence.duration.until", { time: formatTimeSmartShort(me.presenceExpiresAt) });
}

export function renderStatusMenu(): string {
  const { statusMenu: menu, me } = uiContext.state;
  if (!menu || !me) return "";
  const mode = menu.pendingMode ?? (me.presenceMode === "offline" ? "online" : me.presenceMode) ?? "online";
  const online = mode === "online";
  const saving = menu.request === "saving";
  const custom = menu.draftCustom ?? me.customStatus ?? "";
  const existing = mode === me.presenceMode && menu.draftMinutes === null && !menu.pendingMode
    ? privateStatusDuration(me) : "";
  const selectedMinutes = menu.draftMinutes ?? (existing ? null : 0);
  const modes = (["online", "idle", "dnd", "invisible"] as const).map(item => {
    const active = mode === item;
    return `<button type="button" class="status-menu-option" data-status-mode="${item}" role="radio" aria-checked="${active}" tabindex="${active ? 0 : -1}">
        <span class="presence-dot ${presenceDotClass(item)}" aria-hidden="true"></span>
        ${escapeHtml(presenceLabel(item))}
      </button>`;
  }).join("");
  const durations = [15, 60, 480, 1440, 4320, 0].map(minutes => {
    const active = !online && minutes === selectedMinutes;
    return `<button type="button" data-minutes="${minutes}" role="radio" aria-checked="${active}" tabindex="${active || (selectedMinutes === null && minutes === 15) ? 0 : -1}">${t("presence.duration." + minutes)}</button>`;
  }).join("");
  return `
    <form class="status-menu" aria-busy="${saving}">
      <header class="status-menu-header">
        <button type="button" class="status-menu-back" data-status-menu-close aria-label="${t("presence.menu.close")}">${icon("chevron-down", { size: 18 })}</button>
        <h2 id="status-menu-title">${t("presence.menu.title")}</h2>
      </header>
      <fieldset class="status-menu-body"${saving ? " disabled" : ""}>
        <div class="status-menu-list" role="radiogroup" aria-labelledby="status-menu-title">${modes}</div>
        <fieldset class="status-duration" ${online ? "disabled" : ""}>
          <legend id="status-duration-heading">${t("presence.duration")}</legend>
          <span class="status-menu-auto">${escapeHtml(existing)}</span>
          <div class="status-duration-list" role="radiogroup" aria-labelledby="status-duration-heading">${durations}</div>
        </fieldset>
        <div class="status-caption">
          <label for="status-custom-input">${t("presence.menu.custom")}</label>
          <span role="alert" class="status-menu-error">${menu.request === "error" ? t("presence.menu.error") : ""}</span>
        </div>
        <div class="status-menu-input-wrap">
          <input id="status-custom-input" type="text" maxlength="64" autocomplete="off" placeholder="${t("presence.menu.placeholder")}" value="${escapeHtml(custom)}" />
          <button type="button" id="status-clear" aria-label="${t("presence.menu.clear")}" ${custom ? "" : "disabled"}>${icon("x", { size: 15 })}</button>
        </div>
        <button type="submit" class="primary status-menu-apply">${icon("check", { size: 16 })}${t(saving ? "common.saving" : "presence.menu.done")}</button>
      </fieldset>
    </form>
  `;
}

export function getRoleColor(
  roleCode: string | undefined | null,
): string | undefined {
  if (!roleCode) return undefined;
  if (uiContext.state.wsRoles.length > 0) {
    const role = uiContext.state.wsRoles.find((r) => r.code === roleCode);
    if (role) return role.color ?? undefined;
  }
  return uiContext.ROLE_COLORS_FALLBACK[roleCode];
}

export function getUserColor(
  userId: string,
  primaryRole: string | undefined | null,
): string | undefined {
  if (uiContext.state.wsRoles.length === 0) {
    return getRoleColor(primaryRole); // данные не загружены — fallback
  }
  if (!uiContext.userColorCache) uiContext.userColorCache = new Map();
  if (uiContext.userColorCache.has(userId))
    return uiContext.userColorCache.get(userId);
  let color: string | undefined;
  // wsRoles приходит с бэка отсортированным по position desc.
  for (const r of uiContext.state.wsRoles) {
    if (!r.color) continue;
    if (
      r.memberUserIds.includes(userId) ||
      (primaryRole && r.code === primaryRole)
    ) {
      color = r.color;
      break;
    }
  }
  uiContext.userColorCache.set(userId, color);
  return color;
}

export async function loadWsRoles(
  workspaceId: string,
  generation?: number,
): Promise<void> {
  try {
    const data = await uiContext.httpClient.get<{ items: WorkspaceRole[] }>(
      `/api/v1/workspaces/${workspaceId}/roles`,
    );
    // Race-guard: ответ устарел если юзер успел переключить воркспейс.
    if (
      uiContext.state.selectedWorkspaceId !== workspaceId ||
      (generation !== undefined && generation !== uiContext.syncGeneration)
    )
      return;
    uiContext.state.wsRoles = data.items ?? [];
    uiContext.userColorCache = null;
    queueRender("all");
  } catch {
    // Не критично — fallback к хардкоду в getRoleColor.
  }
}

export function decorationClass(id: string | undefined | null): string {
  if (!id) return "";
  return isAvatarFrame(id) ? ` avatar-deco-${id}` : "";
}

export function renderAvatar(opts: AvatarOpts): string {
  const letter = (opts.fallbackText || "?").charAt(0).toUpperCase();
  const dot =
    opts.online === undefined || opts.online === null
      ? ""
      : `<span class="avatar-dot${opts.online ? " on" : " off"}"></span>`;
  const cls =
    `avatar-pic ${opts.className ?? ""}`.trim() +
    decorationClass(opts.decoration);
  const style = `width:${opts.sizePx}px;height:${opts.sizePx}px;font-size:${Math.round(opts.sizePx * 0.45)}px;`;
  if (opts.avatarMediaId) {
    return `<span class="${cls} has-media" data-avatar-media="${escapeHtml(opts.avatarMediaId)}" style="${style}"><span class="avatar-letter">${escapeHtml(letter)}</span>${dot}</span>`;
  }
  return `<span class="${cls}" style="${style}"><span class="avatar-letter">${escapeHtml(letter)}</span>${dot}</span>`;
}

export function renderAccountIdentity(userId: string, surface: "strip" | "members" | "settings"): string {
  const appearance = resolveAuthorAppearance(userId);
  const me = uiContext.state.me?.id === userId ? uiContext.state.me : null;
  const member = membersById().get(userId);
  const presence = resolveUserPresence(userId, me ?? member);
  const name = appearance.displayName || appearance.username || "—";
  const avatar = renderAvatar({
    avatarMediaId: appearance.avatarMediaId,
    fallbackText: name,
    sizePx: { strip: 32, members: 28, settings: 36 }[surface],
    decoration: appearance.avatarDecoration,
  });
  const style = authorColorStyle(userId, appearance);
  const badge = authorBadge(userId, appearance);
  const dot = `<span class="presence-dot ${presenceDotClass(presence.mode)}"></span>`;
  if (surface === "settings") {
    return `
      <span class="settings-user-avatar user-strip-avatar-wrap">${avatar}${dot}</span>
      <span class="settings-user-body">
        <span class="settings-user-name"><span${style}>${escapeHtml(name)}</span>${badge}</span>
        <span class="settings-user-hint">${escapeHtml(t("settings.user.edit"))}</span>
      </span>`;
  }
  if (surface === "strip") {
    const subline = presence.customStatus ? escapeHtml(presence.customStatus) : presenceLabel(presence.mode);
    return `
      <span class="user-strip-avatar-wrap">${avatar}${dot}</span>
      <span class="user-strip-name">
        <span class="user-name" data-tooltip="${escapeHtml(name)}"><span${style}>${escapeHtml(name)}</span>${badge}</span>
        <span class="user-sub">${subline}</span>
      </span>`;
  }
  return `
    <span class="member-sidebar-avatar-wrap">${avatar}${dot}</span>
    <span class="member-sidebar-body">
      <span class="member-sidebar-name"${style}>${escapeHtml(name)}</span>${badge}
      ${presence.customStatus ? `<span class="member-sidebar-status">${escapeHtml(presence.customStatus)}</span>` : ""}
    </span>`;
}

export function renderMemberSidebar(): string {
  if (uiContext.state.membersLoading && uiContext.state.members.length === 0) {
    return `<aside class="member-sidebar"><div class="member-sidebar-empty">${t("common.loading")}</div></aside>`;
  }
  const sorted = uiContext.state.members.filter(m => !m.bot || assistantEnabled()).sort((a, b) => {
    const an = a.displayName || a.username;
    const bn = b.displayName || b.username;
    return an.localeCompare(bn, "ru");
  });
  const presenceOf = (m: Member) => m.bot === "assistant"
    ? resolvePresence({ online: assistantOnline() })
    : resolveUserPresence(m.userId, m);
  const renderItem = (m: Member) => {
    const presence = presenceOf(m);
    const cls = `member-sidebar-item${presence.online ? "" : " offline"}`;
    if (m.bot !== "assistant") {
      return `<li class="${cls}" role="button" tabindex="0" data-member-user="${escapeHtml(m.userId)}">${renderAccountIdentity(m.userId, "members")}</li>`;
    }
    const name = m.displayName || m.username;
    const style = authorColorStyle(m.userId, resolveAuthorAppearance(m.userId));
    const effMode = presence.mode;
    const subline = presence.customStatus
      ? `<span class="member-sidebar-status">${escapeHtml(presence.customStatus)}</span>`
      : "";
    const avatar = `<span class="assistant-avatar" aria-hidden="true"${botAvatarAttrs("assistant")}></span>`;
    const body = `<span class="member-sidebar-avatar-wrap">
          ${avatar}
          <span class="presence-dot ${presenceDotClass(effMode)}"></span>
        </span>
        <span class="member-sidebar-body">
          <span class="member-sidebar-name"${style}>${escapeHtml(name)}</span>${badgeHtml(m.badgeEmoji, m.badgeLabel)}
          ${subline}
        </span>`;
    return `<li><button type="button" class="${cls}" data-member-user="${escapeHtml(m.userId)}" data-assistant-profile aria-haspopup="dialog">${body}</button></li>`;
  };
  const renderGroup = (label: string, items: Member[]) =>
    items.length === 0
      ? ""
      : `<div class="member-sidebar-group">${escapeHtml(label)} — ${items.length}</div>
         <ul class="member-sidebar-list">${items.map(renderItem).join("")}</ul>`;
  // H.3 → Wave 5: секции строятся из hoisted-ролей воркспейса (включая
  // кастомные) по position desc. Онлайн-юзер попадает в секцию своей
  // высшей hoisted-роли (union: workspace_role_members + primary role);
  // остальные онлайн — «В сети», все офлайн — «Не в сети». Пока wsRoles
  // не загружен — fallback к жёсткой схеме owner/admin/moderator.
  const online = sorted.filter((m) => presenceOf(m).online);
  const offline = sorted.filter((m) => !presenceOf(m).online);
  let groupsHtml: string;
  if (uiContext.state.wsRoles.length > 0) {
    const hoisted = uiContext.state.wsRoles.filter((r) => r.hoisted); // уже position desc
    const used = new Set<string>();
    const sections: string[] = [];
    for (const role of hoisted) {
      const members = online.filter(
        (m) =>
          !used.has(m.userId) &&
          (role.memberUserIds.includes(m.userId) || m.role === role.code),
      );
      members.forEach((m) => used.add(m.userId));
      sections.push(renderGroup(roleDisplayName(role), members));
    }
    const rest = online.filter((m) => !used.has(m.userId));
    sections.push(renderGroup(t("members.online"), rest));
    groupsHtml = sections.join("");
  } else {
    const owners = online.filter((m) => m.role === "owner");
    const admins = online.filter((m) => m.role === "admin");
    const moderators = online.filter((m) => m.role === "moderator");
    const onlineMembers = online.filter(
      (m) => m.role !== "owner" && m.role !== "admin" && m.role !== "moderator",
    );
    groupsHtml =
      renderGroup(t("members.owner"), owners) +
      renderGroup(t("members.admins"), admins) +
      renderGroup(t("members.mods"), moderators) +
      renderGroup(t("members.online"), onlineMembers);
  }
  return `
    <aside class="member-sidebar">
      ${groupsHtml}
      ${renderGroup(t("members.offline"), offline)}
      ${sorted.length === 0 ? `<div class="member-sidebar-empty">${t("members.none")}</div>` : ""}
    </aside>
  `;
}

export function renderChannelMenu(): string {
  const menu = uiContext.state.channelMenu;
  if (!menu) return "";
  const ch = uiContext.state.channels.find((c) => c.id === menu.channelId);
  if (!ch) return "";
  const ws = uiContext.state.workspaces.find((w) => w.id === ch.workspaceId);
  const canManage = !!ws && canWorkspace("channel.update", ws.id);
  const canModerate = !!ws && canWorkspace("invite.manage", ws.id);
  const hasUnread = (uiContext.state.unread[ch.id] ?? 0) > 0;
  // Wave 4: уровень уведомлений. Явный канальный выбор; пусто = наследовать
  // от воркспейса (показываем что унаследуется).
  const explicitLevel = uiContext.state.notifPrefs.channels[ch.id] ?? "";
  const muted = isChannelMuted(ch.id);
  const mute = uiContext.state.notifPrefs.mutes?.[ch.id];
  const anchor = `style="--menu-x:${menu.x}px;--menu-y:${menu.y}px;"`;
  const arrow = icon("chevron-down", { size: 15 });
  const durations = muted ? "" : `
    <div id="channel-mute-durations" class="channel-menu channel-mute-menu" role="menu"
         aria-labelledby="channel-mute-picker" ${menu.mutePicker ? "" : "hidden"}>
      <div class="channel-mute-options">
        ${[15, 60, 180, 480, 1440, 0].map(minutes =>
          `<button class="channel-menu-item" role="menuitem" data-channel-action="mute" data-id="${ch.id}" data-minutes="${minutes}">${icon(minutes ? "clock" : "bell", { size: 14 })} ${t(minutes === 0 ? "notif.forever" : minutes === 180 ? "notif.180" : "presence.duration." + minutes)}</button>`
        ).join("")}
      </div>
    </div>`;
  const inheritedLevel = isNotifLevel(
    uiContext.state.notifPrefs.workspaces[ch.workspaceId],
  )
    ? uiContext.state.notifPrefs.workspaces[ch.workspaceId]
    : "all";
  const notifItem = (lvl: string, label: string) => {
    const active = !mute && explicitLevel === lvl;
    return `<button class="channel-menu-item notif-level${active ? " checked" : ""}" role="menuitemradio" aria-checked="${active}" data-channel-action="notif" data-id="${ch.id}" data-level="${lvl}"><span>${active ? icon("check",{size:14}) : ""}</span>${label}</button>`;
  };
  return `
    <div class="channel-menu-backdrop" data-channel-menu-close></div>
    <div class="channel-menu channel-notif-menu" ${anchor} role="menu">
      <div class="channel-menu-header">${channelPrefix(ch)} ${escapeHtml(ch.name)}</div>
      ${hasUnread ? `<button class="channel-menu-item" data-channel-action="mark-read" data-id="${ch.id}">${t("menu.markread")}</button>` : ""}
      ${canModerate ? `<button class="channel-menu-item" data-channel-action="invite" data-id="${ch.id}">${t("menu.invite")}</button>` : ""}
      <div class="channel-menu-separator"></div>
      <div class="channel-menu-subheader">${t("modal.notifications")}</div>
      ${notifItem("", t("menu.notif_inherit", { lvl: t(`notif.short.${inheritedLevel}`) }))}
      ${notifItem("all", t("notif.all"))}
      ${notifItem("mentions", t("notif.mentions"))}
      ${muted ? `<button class="channel-menu-item mute-toggle checked" data-channel-action="notif" data-id="${ch.id}" data-level="${mute?.level ?? (inheritedLevel === "none" ? "all" : "")}">${icon("bell",{size:14})}<span>${t("notif.unmute")}${mute?.until ? `<small>${t("presence.duration.until",{time:formatTimeSmartShort(mute.until)})}</small>` : ""}</span></button>` :
        `<button id="channel-mute-picker" class="channel-menu-item mute-toggle" role="menuitem" aria-haspopup="menu"
                 aria-expanded="${!!menu.mutePicker}" aria-controls="channel-mute-durations"
                 data-channel-action="mute-picker" data-id="${ch.id}">${icon("clock",{size:14})}${t("notif.mute")}${arrow}</button>`}
      <div class="channel-menu-separator"></div>
      ${canManage ? `<button class="channel-menu-item" data-channel-action="rename" data-id="${ch.id}">${t("menu.rename")}</button>` : ""}
      ${ws && canWorkspace("channel.create", ws.id) ? `<button class="channel-menu-item" data-channel-action="clone" data-id="${ch.id}">${t("menu.clone")}</button>` : ""}
      ${canManage ? `<button class="channel-menu-item" data-channel-action="${ch.archivedAt ? "unarchive" : "archive"}" data-id="${ch.id}">${ch.archivedAt ? t("menu.unarchive") : t("menu.archive")}</button>` : ""}
      <button class="channel-menu-item" data-channel-action="copy-id" data-id="${ch.id}">${t("menu.copyid")}</button>
      ${ws && canWorkspace("channel.delete", ws.id) ? `<div class="channel-menu-separator"></div><button class="channel-menu-item danger" data-channel-action="delete" data-id="${ch.id}">${t("menu.delete_channel")}</button>` : ""}
    </div>
    ${durations}
  `;
}

// H.2: ПКМ-меню на иконке воркспейса. Для owner/admin показывает действия
// «Загрузить иконку» / «Удалить иконку», остальным — «Скопировать ID».
export function renderWorkspaceMenu(): string {
  const menu = uiContext.state.workspaceMenu;
  if (!menu) return "";
  const ws = uiContext.state.workspaces.find((w) => w.id === menu.workspaceId);
  if (!ws) return "";
  const canManage = canWorkspace("workspace.update", ws.id);
  return `
    <div class="channel-menu-backdrop" data-workspace-menu-close></div>
    <div class="channel-menu" style="left:${menu.x}px;top:${menu.y}px;" role="menu">
      <div class="channel-menu-header">${escapeHtml(ws.name)}</div>
      ${canManage ? `<button class="channel-menu-item" data-workspace-action="upload-icon" data-id="${ws.id}">${ws.avatarMediaId ? t("menu.icon.change") : t("menu.icon.upload")}</button>` : ""}
      ${canManage && ws.avatarMediaId ? `<button class="channel-menu-item" data-workspace-action="remove-icon" data-id="${ws.id}">${t("menu.icon.remove")}</button>` : ""}
      ${canWorkspace("role.manage", ws.id) ? `<button class="channel-menu-item" data-workspace-action="manage-roles" data-id="${ws.id}">${t("menu.manage_roles")}</button>` : ""}
      <div class="channel-menu-separator"></div>
      <div class="channel-menu-subheader">${t("menu.ws_notifications")}</div>
      ${(() => {
        const cur = uiContext.state.notifPrefs.workspaces[ws.id] ?? "";
        const item = (lvl: string, label: string) =>
          `<button class="channel-menu-item notif-level${cur === lvl ? " checked" : ""}" data-workspace-action="notif" data-id="${ws.id}" data-level="${lvl}">${cur === lvl ? "✓" : "·"} ${label}</button>`;
        return (
          item("", t("notif.all")) +
          item("mentions", t("notif.mentions")) +
          item("none", t("notif.none"))
        );
      })()}
      <div class="channel-menu-separator"></div>
      <button class="channel-menu-item" data-workspace-action="copy-id" data-id="${ws.id}">${t("menu.copyid")}</button>
    </div>
  `;
}

// Wave 5 (J.5b): ПКМ-меню категории — права + копирование ID.
export function renderCategoryMenu(): string {
  const menu = uiContext.state.categoryMenu;
  if (!menu) return "";
  const cat = uiContext.state.categories.find((c) => c.id === menu.categoryId);
  if (!cat) return "";
  const ws = uiContext.state.workspaces.find(
    (w) => w.id === uiContext.state.selectedWorkspaceId,
  );
  const canManage = !!ws && canWorkspace("channel.update", ws.id);
  return `
    <div class="channel-menu-backdrop" data-category-menu-close></div>
    <div class="channel-menu category-menu" style="left:${menu.x}px;top:${menu.y}px;" role="menu">
      <div class="channel-menu-header">${escapeHtml(cat.name)}</div>
      ${canManage ? `<button class="channel-menu-item" data-category-action="rename" data-id="${cat.id}">${t("menu.rename")}</button>
      <button class="channel-menu-item" data-category-action="permissions" data-id="${cat.id}">${t("menu.cat_perms")}</button>` : ""}
      <button class="channel-menu-item" data-category-action="copy-id" data-id="${cat.id}">${t("menu.copyid")}</button>
      ${canManage ? `<div class="channel-menu-separator"></div>
      <button class="channel-menu-item danger" data-category-action="delete" data-id="${cat.id}">${t("menu.delete_category")}</button>` : ""}
    </div>
  `;
}

export function resolvePeerAvatarMediaId(
  userId: string | null,
): string | undefined {
  if (!userId) return undefined;
  if (uiContext.state.me && userId === uiContext.state.me.id)
    return uiContext.state.me.avatarMediaId;
  const member = membersById().get(userId);
  if (member) return member.avatarMediaId;
  const dm = dmsByPeer().get(userId);
  if (dm) return dm.peer.avatarMediaId;
  if (!uiContext.peerProfileCache.has(userId)) {
    uiContext.peerProfileCache.set(userId, null);
    const client = uiContext.httpClient;
    const sessionId = client.getTokens()?.sessionId;
    const started = profileAppearanceRevision();
    void client
      .get<UserProfileData>(`/api/v1/users/${userId}`)
      .then((p) => {
        if (client !== uiContext.httpClient || client.getTokens()?.sessionId !== sessionId) return;
        uiContext.peerProfileCache.set(userId, applyAppearanceSnapshot(userId, p, started));
        render();
      })
      .catch(() => {
        /* останется letter-placeholder */
      });
  }
  return uiContext.peerProfileCache.get(userId)?.avatarMediaId;
}
