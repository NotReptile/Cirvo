import { refreshSearchResults } from "./activity";
import {
  acknowledgeRead, firstMissedMessage, openHistory, readRevision,
  recoverMissedMessages, unreadFromSnapshot, viewingConversation,
} from "./conversationRead";
import { remoteAudioRouter } from "../../call/remoteAudio";
import { toggleCameraFromUI } from "./cameraPreview";
import { getVoiceSettings } from "../../call/voiceSettings";
import { confirmDialog } from "../dialogs";
import { bindEvent } from "../dom";
import { describeError } from "../errors";
import { applyPresenceSnapshot, decideAutomaticStatus, hasPresenceActivity, isConversationActive, presenceRevision, syncPresenceSurfaces } from "../presence";
import { getSystemIdleMilliseconds } from "../tauriActivity";
import { requestNotificationPermission, showDesktopNotification } from "../tauriNotifications";
import {
  dispatchKeyDown as dispatchHotkeyDown,
  dispatchKeyUp as dispatchHotkeyUp,
  getBinding as getHotkeyBinding,
  onBindingChange,
  registerHotkey,
  releaseAllHold,
} from "../hotkeys";
import { t } from "../i18n";
import { icon } from "../icons";
import {
  getNotificationSettings,
  playNotificationSound,
  playVoiceSound,
} from "../notificationSettings";
import { queueRender, requestRender as render } from "../runtime";
import { rememberChannel, workspaceTarget } from "./workspaceNavigation";
import { uiContext } from "../state";
import { toggleScreenShare } from "./screenQuality";
import {
  setHandlers as setGlobalHandlers,
  setStatusChangeListener,
  syncGlobalShortcuts,
  globalHandles,
  type VoiceAction,
} from "../tauriHotkeys";
import { relaunchApp } from "../tauriUpdater";
import { startClientUpdates } from "./clientUpdates";
import type {
  AuditEntry,
  Channel,
  ChannelCategory,
  DMItem,
  ForumPost,
  FriendItem,
  Invite,
  Me,
  Message,
  NotifLevel,
  ChannelMute,
  NotificationItem,
  NotificationPayload,
  PresenceMode,
  SearchHit,
} from "../types";
import { escapeHtml } from "../util/html";
import { assistantActivity } from "./assistantActivity";
import { assistantEnabled, assistantProfileOpen } from "./assistantProfile";
import { dismissAssistantProfile } from "./profile";
import { describePeer } from "./callView";
import { announceAction, setTransientStatus } from "./helpers";
import { abandonInitialHistory, beginInitialHistory, finishInitialHistory, isCurrentInitialHistory, mergeHistory, visibleRange } from "./history";
import { reconcileThreadSnapshot, wasThreadDeleted, withoutDeletedThread } from "./threadState";
import { jumpToMessage, updateMessageList } from "./messageList";
import { loadAllVoicePeeks, loadWorkspaces, selectWorkspace } from "./session";
import { maybeCaptureKey } from "./settingsHotkeys";
import { leaveProfileCatalog } from "./profileSettings";
import { leaveThemeCatalog } from "./settingsAppearance";
import { guardSettingsExit } from "./settingsExit";
import { loadWsRoles } from "./shell";
import { loadMembers } from "./loadMembers";
import { applyAppearanceSnapshot, profileAppearanceRevision } from "./profileAppearance";
export { loadMembers } from "./loadMembers";
import { channelCapabilities, loadChannelCapabilities, loadWorkspaceCapabilities } from "./capabilities";
import { loadVoicePeek } from "./voicePeeks";
import { needsChannelAgeConfirmation } from "./channelAge";

// A jump from a preview or notification should not visit and mark the first
// text channel as read on the way to the requested channel.
export async function openWorkspaceChannel(workspaceId: string, channelId?: string): Promise<void> {
  uiContext.state.dmMode = false;
  if (uiContext.state.selectedWorkspaceId !== workspaceId) {
    await selectWorkspace(workspaceId, false, channelId);
  } else if (channelId && channelId !== uiContext.state.selectedChannelId &&
             uiContext.state.channels.some(channel => channel.id === channelId)) {
    await selectChannel(channelId);
  } else {
    render();
  }
}

export async function selectChannel(id: string): Promise<void> {
  if (wasThreadDeleted(id)) return;
  const history = beginInitialHistory(id);
  rememberChannel(id);
  uiContext.state.selectedChannelId = id;
  uiContext.state.windowStart = null;
  uiContext.state.messages = [];
  uiContext.state.editingMessageId = null;
  uiContext.state.pinsPopupOpen = false;
  uiContext.state.replyingTo = null;
  uiContext.state.messagesCursor = null;
  uiContext.state.messagesHasMore = false;
  uiContext.state.messagesLoadingOlder = false;
  uiContext.state.stickToBottom = true;
  uiContext.state.restoreScrollBottom = null;
  uiContext.state.firstUnreadId = null;
  render();
  const ch = uiContext.state.channels.find((c) => c.id === id);
  if (needsChannelAgeConfirmation(ch)) {
    abandonInitialHistory(history);
    return;
  }
  if (Array.isArray(ch?.actions)) channelCapabilities.set(id, { mode: "known", actions: ch.actions });
  else await loadChannelCapabilities(id);
  if (!isCurrentInitialHistory(history)) {
    abandonInitialHistory(history);
    return;
  }
  if (ch?.kind === "voice") {
    abandonInitialHistory(history);
    try {
      await loadVoicePeek(ch.workspaceId, id);
    } catch (err) {
      if (uiContext.state.selectedChannelId === id) setTransientStatus(describeError(err));
    }
    return;
  }
  // Wave 9: форум — вместо сообщений грузим список постов.
  if (ch?.kind === "forum") {
    abandonInitialHistory(history);
    await loadForumPosts(id);
    return;
  }
  // Параллельно: read-receipt (для divider'а) и сами сообщения.
  type ReadCursor = { lastReadAt?: string; lastMessageId?: string };
  const [readState, data] = await Promise.all([
    uiContext.httpClient
      .get<ReadCursor>(`/api/v1/channels/${id}/read`)
      .catch((): ReadCursor => ({})),
    uiContext.httpClient.get<{ items: Message[]; nextCursor?: string }>(
      `/api/v1/channels/${id}/messages?limit=50`,
    ),
  ]).catch((error: unknown) => {
    const current = isCurrentInitialHistory(history);
    abandonInitialHistory(history);
    if (current) render();
    throw error;
  });
  if (!isCurrentInitialHistory(history)) return;
  // A busy background channel can have its first missed message outside the
  // latest page. Fetch that exact page, keeping the existing history gaps.
  const first = firstMissedMessage(id);
  let around: Message[] = [];
  if (data.nextCursor && first && !data.items.some(item => item.id === first) &&
      !uiContext.state.messages.some(item => item.id === first)) {
    around = await uiContext.httpClient.get<{ items: Message[] }>(
      `/api/v1/channels/${id}/messages?limit=100&around=${encodeURIComponent(first)}`,
    ).then(page => page.items ?? [], () => []);
  }
  const live = new Set(uiContext.state.messages.map(m => m.id));
  if (!finishInitialHistory(history, (data.items ?? []).slice().reverse())) return;
  uiContext.state.messagesCursor = data.nextCursor || null;
  uiContext.state.messagesHasMore = !!data.nextCursor;
  if (around.length) {
    mergeHistory(around);
    const earliest = uiContext.state.messages[0];
    if (earliest) uiContext.state.messagesCursor = `${earliest.createdAt}|${earliest.id}`;
  }
  uiContext.state.stickToBottom = true;
  openHistory(id, live, readState.lastReadAt, readState.lastMessageId);
  render();
}

export async function joinVoiceChannel(id: string): Promise<boolean> {
  const channel = uiContext.state.channels.find(ch => ch.id === id && ch.kind === "voice" && !ch.archivedAt);
  if (!channel) return false;
  if (needsChannelAgeConfirmation(channel)) {
    await selectChannel(id);
    return false;
  }
  await uiContext.voiceMgr.join(id);
  applyPttModeToActiveSessions();
  return true;
}

// Wave 9: загрузка постов форума. Вызывается из selectChannel и из
// realtime-обработчиков (новый тред / новое сообщение в треде), когда
// открыт родительский форум.
// keepCurrent=true — refresh по realtime-событию: старые карточки остаются
// видимыми, пока грузится свежий список (без мигания). false (вход в
// канал) — чистим, чтобы не мелькали посты предыдущего форума.
export async function loadForumPosts(
  channelId: string,
  keepCurrent = false,
): Promise<void> {
  uiContext.state.forumPostsLoading = true;
  if (!keepCurrent) {
    uiContext.state.forumPosts = [];
  }
  render();
  try {
    const data = await uiContext.httpClient.get<{ items: ForumPost[] }>(
      `/api/v1/channels/${channelId}/forum/posts`,
    );
    if (uiContext.state.selectedChannelId !== channelId) return;
    uiContext.state.forumPosts = data.items ?? [];
  } catch (err) {
    if (uiContext.state.selectedChannelId !== channelId) return;
    uiContext.state.forumPosts = [];
    uiContext.state.status = describeError(err);
  } finally {
    if (uiContext.state.selectedChannelId === channelId) {
      uiContext.state.forumPostsLoading = false;
      render();
    }
  }
}

export async function loadUnread(
  workspaceId: string,
  generation?: number,
): Promise<void> {
  const started = readRevision();
  try {
    const data = await uiContext.httpClient.get<{
      items: { channelId: string; unreadCount: number }[];
    }>(`/api/v1/workspaces/${workspaceId}/unread`);
    if (
      uiContext.state.selectedWorkspaceId !== workspaceId ||
      (generation !== undefined && generation !== uiContext.syncGeneration)
    )
      return;
    const map: Record<string, number> = {};
    for (const it of data.items ?? []) {
      if (wasThreadDeleted(it.channelId)) continue;
      map[it.channelId] = unreadFromSnapshot(it.channelId, it.unreadCount, started);
    }
    for (const channel of uiContext.state.channels) {
      if (!(channel.id in map) && firstMissedMessage(channel.id)) {
        map[channel.id] = unreadFromSnapshot(channel.id, 0, started);
      }
    }
    uiContext.state.unread = map;
    queueRender("all");
  } catch (err) {
    uiContext.state.status = describeError(err);
  }
}

// Проверка обновлений на старте сессии + раз в 6 часов. Сначала показываем
// «Что нового», если прошлый запуск завершился установкой обновления.
export async function initUpdateCheck(): Promise<void> {
  try {
    const raw = localStorage.getItem("cirvo:pending-changelog");
    if (raw) {
      localStorage.removeItem("cirvo:pending-changelog");
      const data = JSON.parse(raw) as { version: string; notes?: string };
      void confirmDialog({
        title: t("chat.ui.updated", { version: data.version }),
        body: data.notes?.trim() || t("chat.ui.updateInstalled"),
        confirmLabel: t("chat.ui.ok"),
      });
    }
  } catch {
    /* битый JSON в localStorage — просто пропускаем */
  }
  startClientUpdates();
}

export async function startUpdateInstall(): Promise<void> {
  if (
    !uiContext.updateHandle ||
    uiContext.updatePhase === "downloading" ||
    uiContext.updatePhase === "ready"
  )
    return;
  uiContext.updatePhase = "downloading";
  const handle = uiContext.updateHandle;
  uiContext.updatePct = null;
  render();
  try {
    await handle.install((pct) => {
      if (uiContext.updateHandle !== handle) return;
      // Прогресс — прямой DOM-mutate: render() на каждый chunk дёргал бы
      // фокус и пересоздавал message-list.
      uiContext.updatePct = pct;
      const el = uiContext.rootEl.querySelector<HTMLElement>(
        "#update-banner-text",
      );
      if (el)
        el.textContent =
          pct === null
            ? t("chat.ui.downloading")
            : t("chat.ui.downloadProgress", { percent: pct });
    });
    if (uiContext.updateHandle !== handle) return;
    // «Что нового» покажем после перезапуска уже новой версией.
    localStorage.setItem(
      "cirvo:pending-changelog",
      JSON.stringify({
        version: handle.version,
        notes: handle.notes ?? "",
      }),
    );
    uiContext.updatePhase = "ready";
    render();
    await relaunchApp();
  } catch (err) {
    if (uiContext.updateHandle !== handle) return;
    // The native installer consumes the pending update even on failure.
    uiContext.updateHandle = null;
    uiContext.updatePhase = "unavailable";
    uiContext.state.status = describeError(err);
    render();
  }
}

export function renderUpdateBanner(): string {
  if (uiContext.updatePhase === "available" && uiContext.updateHandle) {
    return `
      <div class="update-banner" role="status">
        <span id="update-banner-text">${t("chat.ui.updateAvailable", { version: escapeHtml(uiContext.updateHandle.version) })}</span>
        <button id="update-install">${t("chat.ui.install")}</button>
      </div>
    `;
  }
  if (uiContext.updatePhase === "downloading") {
    return `
      <div class="update-banner" role="status">
        <span class="conn-banner-spinner update-banner-spinner"></span>
        <span id="update-banner-text">${uiContext.updatePct === null ? t("chat.ui.downloading") : t("chat.ui.downloadProgress", { percent: uiContext.updatePct })}</span>
      </div>
    `;
  }
  if (uiContext.updatePhase === "ready") {
    return `<div class="update-banner" role="status"><span>${t("chat.ui.restarting")}</span></div>`;
  }
  return "";
}

// При смене воркспейса устаревшие ответы отбрасываются, но исходный
// WebSocket-снимок остаётся активным и сохраняет накопленные события.
export async function resyncAfterReconnect(
  cursorToAcknowledge?: number,
): Promise<void> {
  const realtime = uiContext.realtimeClient;
  const snapshotId = realtime.getPendingSnapshotId();
  if (snapshotId === null) return;
  while (realtime.getPendingSnapshotId() === snapshotId) {
    const generation = ++uiContext.syncGeneration;
    try {
      if (!(await loadSnapshot(generation))) continue;
      if (realtime.getPendingSnapshotId() !== snapshotId) return;
      realtime.completeSnapshot(cursorToAcknowledge);
      render();
    } catch (err) {
      if (generation !== uiContext.syncGeneration) continue;
      if (realtime.getPendingSnapshotId() === snapshotId) uiContext.state.status = describeError(err);
    }
    return;
  }
}

async function loadSnapshot(generation: number): Promise<boolean> {
  const previousWorkspace = uiContext.state.selectedWorkspaceId;
  let survivingParent: string | undefined;
  await loadWorkspaces(generation);
  if (generation !== uiContext.syncGeneration) return false;

  const workspaceId = uiContext.state.selectedWorkspaceId ?? previousWorkspace;
  if (
    workspaceId &&
    uiContext.state.workspaces.some((w) => w.id === workspaceId)
  ) {
    const [channelsResp, categoriesResp] = await Promise.all([
      uiContext.httpClient.get<{ items: Channel[] }>(
        `/api/v1/workspaces/${workspaceId}/channels`,
      ),
      uiContext.httpClient
        .get<{ items: ChannelCategory[] }>(
          `/api/v1/workspaces/${workspaceId}/categories`,
        )
        .catch(() => ({ items: [] })),
    ]);
    if (
      generation !== uiContext.syncGeneration ||
      uiContext.state.selectedWorkspaceId !== workspaceId
    ) {
      return false;
    }
    const next = (channelsResp.items ?? []).filter(c => !wasThreadDeleted(c.id));
    survivingParent = reconcileThreadSnapshot(uiContext.state, next);
    uiContext.state.channels = next;
    for (const channel of uiContext.state.channels) {
      if (channel.actions) channelCapabilities.set(channel.id, { mode: "known", actions: channel.actions });
      else channelCapabilities.delete(channel.id);
    }
    uiContext.state.categories = categoriesResp.items ?? [];
    if (
      uiContext.state.selectedChannelId &&
      !uiContext.state.channels.some(
        (c) => c.id === uiContext.state.selectedChannelId,
      ) &&
      !uiContext.state.dms.some(
        (d) => d.channelId === uiContext.state.selectedChannelId,
      )
    ) {
      uiContext.state.selectedChannelId = null;
      uiContext.state.messages = [];
    }
    await Promise.all([
      loadMembers(generation),
      loadUnread(workspaceId, generation),
      loadWsRoles(workspaceId, generation),
      loadAllVoicePeeks(workspaceId, generation),
      loadWorkspaceCapabilities(workspaceId),
      ...(uiContext.state.selectedChannelId ? [loadChannelCapabilities(uiContext.state.selectedChannelId)] : []),
    ]);
  }
  await Promise.all([
    loadNotifications(generation),
    loadNotifPrefs(),
    loadDMs(generation),
    loadFriends(generation),
    survivingParent && generation === uiContext.syncGeneration && !uiContext.state.selectedChannelId && !uiContext.state.dmMode
      ? selectChannel(survivingParent)
      : backfillSelectedChannel(generation),
  ]);
  return generation === uiContext.syncGeneration;
}

// Догружает сообщения активного канала, пришедшие пока сокет лежал.
// Если разрыв был коротким — дописываем хвост (по id-дедупу), скролл не
// дёргается. При длинном разрыве сохраняем открытый фрагмент истории.
export async function backfillSelectedChannel(
  generation?: number,
): Promise<void> {
  const id = uiContext.state.selectedChannelId;
  if (!id) return;
  const ch = uiContext.state.channels.find((c) => c.id === id);
  if (ch?.kind === "voice") return;
  try {
    const data = await uiContext.httpClient.get<{
      items: Message[];
      nextCursor?: string;
    }>(`/api/v1/channels/${id}/messages?limit=50`);
    if (
      uiContext.state.selectedChannelId !== id ||
      (generation !== undefined && generation !== uiContext.syncGeneration)
    )
      return;
    const state = uiContext.state;
    const fresh = (data.items ?? []).map(withoutDeletedThread).reverse();
    if (!fresh.length) return;
    const known = new Set(state.messages.map(m => m.id));
    const previous = state.messages.at(-1);
    const appended = fresh.filter(m => !known.has(m.id) &&
      (!previous || Date.parse(m.createdAt) >= Date.parse(previous.createdAt)));
    if (!appended.length) return;
    if (!state.stickToBottom && state.windowStart === null) state.windowStart = visibleRange().start;
    if (previous && !fresh.some(m => known.has(m.id))) {
      if (!state.stickToBottom || firstMissedMessage(id)) {
        // Leave the displayed history in place. mergeHistory records the gap.
        mergeHistory(fresh);
      } else {
        state.messages = fresh;
        state.windowStart = null;
        state.messagesCursor = data.nextCursor || null;
        state.messagesHasMore = !!data.nextCursor;
      }
    } else {
      state.messages = [...state.messages, ...appended];
    }
    recoverMissedMessages(id, appended);
    render(new Set(["messages", "channels"]));
    if (state.dmMode) queueRender("all");
  } catch {
    /* тихо — следующий reconnect повторит */
  }
}

// G.8: загрузка DM-листа. Зовётся на bootstrap и при входе в DM-режим
// (чтобы освежить lastMessageAt/unread, если что-то пришло пока юзер был в ws).
export async function loadDMs(generation?: number): Promise<void> {
  const started = presenceRevision();
  const readStarted = readRevision();
  const appearanceStarted = profileAppearanceRevision();
  uiContext.state.dmsLoading = true;
  try {
    const data = await uiContext.httpClient.get<{ items: DMItem[] }>(
      "/api/v1/dm",
    );
    if (generation !== undefined && generation !== uiContext.syncGeneration)
      return;
    uiContext.state.dms = (data.items ?? []).map((d) => ({
      ...d,
      peer: applyAppearanceSnapshot(d.peer.userId, applyPresenceSnapshot(d.peer.userId, d.peer, started), appearanceStarted),
      unreadCount: unreadFromSnapshot(d.channelId, d.unreadCount, readStarted),
    }));
    uiContext.state.dmUnreadTotal = uiContext.state.dms.reduce(
      (acc, d) => acc + (d.unreadCount ?? 0),
      0,
    );
  } catch (err) {
    uiContext.state.status = describeError(err);
  } finally {
    uiContext.state.dmsLoading = false;
    queueRender("all");
  }
}

// Find-or-create DM с пиром (по userId или username). На успех — открыть
// канал. backend идемпотентен, повторный вызов вернёт существующий.
export async function openDMWith(req: {
  userId?: string;
  username?: string;
}): Promise<void> {
  if (uiContext.state.dmOpening) return;
  uiContext.state.dmOpening = true;
  uiContext.state.dmFindError = null;
  render();
  try {
    const dm = await ensureDM(req);
    uiContext.state.dmMode = true;
    uiContext.state.dmFindQuery = "";
    await selectChannel(dm.channelId);
  } catch (err) {
    uiContext.state.dmFindError = describeError(err);
    render();
  } finally {
    uiContext.state.dmOpening = false;
    render();
  }
}

async function ensureDM(req: {userId?: string; username?: string}): Promise<DMItem> {
  const appearanceStarted = profileAppearanceRevision();
  const client = uiContext.httpClient;
  const sessionId = client.getTokens()?.sessionId;
  const dm = await client.post<DMItem>("/api/v1/dm", req);
  if (uiContext.httpClient !== client || client.getTokens()?.sessionId !== sessionId) {
    throw new Error(t("chat.ui.sessionChanged"));
  }
  dm.peer = applyAppearanceSnapshot(dm.peer.userId, dm.peer, appearanceStarted);
  const existing = uiContext.state.dms.find((item) => item.channelId === dm.channelId);
  uiContext.state.dms = existing
    ? uiContext.state.dms.map((item) => item.channelId === dm.channelId ? {...dm, unreadCount: item.unreadCount} : item)
    : [dm, ...uiContext.state.dms];
  return dm;
}

export async function sendProfileMessage(userId: string, body: string, clientMessageId: string): Promise<void> {
  const client = uiContext.httpClient;
  const dm = await ensureDM({userId});
  const created = await client.post<Message>(`/api/v1/channels/${encodeURIComponent(dm.channelId)}/messages`, {
    body, clientMessageId, attachmentIds: [],
  });
  if (uiContext.httpClient === client && uiContext.state.selectedChannelId === dm.channelId &&
      created?.id && !uiContext.state.messages.some((item) => item.id === created.id)) {
    uiContext.state.messages = [...uiContext.state.messages, {
      ...created, reactions: created.reactions ?? {}, attachments: created.attachments ?? [],
    }];
  }
}

// Переключение в DM-режим (клик на «домик» над ws-rail). Не сбрасываем
// selectedChannelId — он может указывать на DM-канал (тогда сразу его
// откроем). Иначе остаёмся на home-экране со списком DM.
export function enterDMMode(): void {
  rememberChannel();
  uiContext.state.dmMode = true;
  uiContext.state.dmFindError = null;
  uiContext.state.selectedChannelId = null;
  uiContext.state.messages = [];
  render();
  void loadDMs();
  void loadFriends();
}

export function exitDMMode(workspaceId: string): void {
  const state = uiContext.state;
  state.dmMode = false;
  state.dmFindError = null;
  // The current workspace keeps receiving channel, permission and member
  // events while viewing DMs. Refresh just the selected conversation.
  const target = state.selectedWorkspaceId === workspaceId && workspaceTarget(workspaceId);
  const pending = target ? selectChannel(target.id) : selectWorkspace(workspaceId);
  void pending.catch(error => {
    if (!state.dmMode && state.selectedWorkspaceId === workspaceId &&
        (!target || target.id === state.selectedChannelId)) setTransientStatus(describeError(error));
  });
}

export function isNotifLevel(v: string | undefined): v is NotifLevel {
  return v === "all" || v === "mentions" || v === "none";
}

// Эффективный уровень: явный канальный ← workspace ← 'all'. DM-каналы
// workspace'а не имеют — для них работает только канальный уровень.
export function channelNotifLevel(channelId: string, workspaceId?: string): NotifLevel {
  const mute = uiContext.state.notifPrefs.mutes?.[channelId];
  if (mute && (mute.until === null || Date.parse(mute.until) > Date.now())) return "none";
  const explicit = uiContext.state.notifPrefs.channels[channelId];
  if (isNotifLevel(explicit)) return explicit;
  const ws = workspaceId ?? uiContext.state.channels.find((c) => c.id === channelId)?.workspaceId;
  const wsLevel = ws ? uiContext.state.notifPrefs.workspaces[ws] : undefined;
  if (isNotifLevel(wsLevel)) return wsLevel;
  return "all";
}

export function isChannelMuted(channelId: string): boolean {
  return channelNotifLevel(channelId) === "none";
}

let muteTimer: ReturnType<typeof setTimeout> | undefined;
let prefsRevision = 0;

function scheduleMuteExpiry(): void {
  clearTimeout(muteTimer);
  const prefs = uiContext.state.notifPrefs;
  const now = Date.now();
  let next = Infinity;
  for (const [channel, mute] of Object.entries(prefs.mutes ?? {})) {
    if (mute.until === null) continue;
    const end = Date.parse(mute.until);
    if (end > now) next = Math.min(next, end);
    else delete prefs.mutes![channel];
  }
  if (Number.isFinite(next)) muteTimer = setTimeout(() => {
    if (uiContext.state.notifPrefs !== prefs) return;
    scheduleMuteExpiry();
    queueRender("all");
  }, Math.min(next - now, 86_400_000));
}

export async function loadNotifPrefs(): Promise<void> {
  const started = ++prefsRevision;
  const user = uiContext.state.me?.id;
  try {
    const data = await uiContext.httpClient.get<{
      channels: Record<string, string>;
      workspaces: Record<string, string>;
      mutes?: Record<string, ChannelMute>;
    }>("/api/v1/users/me/notification-prefs");
    if (started !== prefsRevision || user !== uiContext.state.me?.id) return;
    const channels = data.channels ?? {};
    for (const [id, mute] of Object.entries(data.mutes ?? {})) {
      if (mute.level) channels[id] = mute.level;
      else delete channels[id];
    }
    uiContext.state.notifPrefs = {
      channels,
      mutes: data.mutes ?? {},
      workspaces: data.workspaces ?? {},
    };
    scheduleMuteExpiry();
    queueRender("all");
  } catch {
    /* prefs не критичны — остаёмся на 'all' */
  }
}

export async function muteChannel(channelId: string, minutes: number): Promise<void> {
  const user = uiContext.state.me?.id;
  try {
    const mute = await uiContext.httpClient.put<ChannelMute>(
      `/api/v1/channels/${channelId}/mute`, { minutes },
    );
    if (user !== uiContext.state.me?.id) return;
    prefsRevision++;
    const prefs = uiContext.state.notifPrefs;
    (prefs.mutes ??= {})[channelId] = mute;
    if (mute.level) prefs.channels[channelId] = mute.level;
    else delete prefs.channels[channelId];
    scheduleMuteExpiry();
  } catch (err) {
    uiContext.state.status = describeError(err);
  }
  render();
}

export async function setChannelNotifLevel(
  channelId: string,
  level: NotifLevel | "",
): Promise<void> {
  const user = uiContext.state.me?.id;
  try {
    await uiContext.httpClient.put(
      `/api/v1/channels/${channelId}/notification-pref`,
      { level },
    );
    if (user !== uiContext.state.me?.id) return;
    prefsRevision++;
    delete uiContext.state.notifPrefs.mutes?.[channelId];
    scheduleMuteExpiry();
    if (level === "") delete uiContext.state.notifPrefs.channels[channelId];
    else uiContext.state.notifPrefs.channels[channelId] = level;
    render();
  } catch (err) {
    uiContext.state.status = describeError(err);
    render();
  }
}

export async function setWorkspaceNotifLevel(
  workspaceId: string,
  level: NotifLevel | "",
): Promise<void> {
  const user = uiContext.state.me?.id;
  try {
    await uiContext.httpClient.put(
      `/api/v1/workspaces/${workspaceId}/notification-pref`,
      { level },
    );
    if (user !== uiContext.state.me?.id) return;
    prefsRevision++;
    if (level === "") delete uiContext.state.notifPrefs.workspaces[workspaceId];
    else uiContext.state.notifPrefs.workspaces[workspaceId] = level;
    render();
  } catch (err) {
    uiContext.state.status = describeError(err);
    render();
  }
}

// ---- Wave 3: друзья ---------------------------------------------------------

export async function loadFriends(generation?: number): Promise<void> {
  const started = presenceRevision();
  uiContext.state.friendsLoading = true;
  try {
    const data = await uiContext.httpClient.get<{ items: FriendItem[] }>(
      "/api/v1/friends",
    );
    if (generation !== undefined && generation !== uiContext.syncGeneration)
      return;
    uiContext.state.friends = (data.items ?? []).map((f) => applyPresenceSnapshot(f.userId, f, started));
    readAcceptedRequests();
    uiContext.state.blockedIds = new Set(
      uiContext.state.friends
        .filter((f) => f.status === "blocked")
        .map((f) => f.userId),
    );
  } catch (err) {
    uiContext.state.status = describeError(err);
  } finally {
    uiContext.state.friendsLoading = false;
    queueRender("all");
  }
}

export async function sendFriendRequest(username: string): Promise<boolean> {
  const state = uiContext.state;
  if (state.friendAddPending) return false;
  const client = uiContext.httpClient;
  const sessionId = client.getTokens()?.sessionId;
  const current = () => client === uiContext.httpClient && client.getTokens()?.sessionId === sessionId;
  state.friendAddPending = true;
  state.friendAddError = state.friendAddOk = null;
  render();
  try {
    const res = await client.post<{ status: string }>(
      "/api/v1/friends/requests",
      { username },
    );
    if (!current()) return false;
    state.friendAddOk =
      res.status === "accepted"
        ? t("chat.ui.nowFriends", { name: username })
        : t("chat.ui.sentFriendRequest", { name: username });
    void loadFriends(uiContext.syncGeneration);
    return true;
  } catch (err) {
    if (current()) state.friendAddError = describeError(err);
    return false;
  } finally {
    if (current()) {
      state.friendAddPending = false;
      render();
    }
  }
}

export async function friendAction(
  userId: string,
  action: "accept" | "remove" | "block" | "unblock",
): Promise<void> {
  try {
    if (action === "accept") {
      await uiContext.httpClient.post(`/api/v1/friends/${userId}/accept`, {});
    } else if (action === "remove") {
      await uiContext.httpClient.del(`/api/v1/friends/${userId}`);
    } else if (action === "block") {
      await uiContext.httpClient.put(`/api/v1/friends/${userId}/block`, {});
    } else {
      await uiContext.httpClient.del(`/api/v1/friends/${userId}/block`);
    }
    await loadFriends();
  } catch (err) {
    uiContext.state.status = describeError(err);
    render();
  }
}

export async function markChannelRead(
  channelId: string,
  messageId: string,
): Promise<void> {
  try {
    await uiContext.httpClient.post(`/api/v1/channels/${channelId}/read`, {
      messageId,
    });
  } catch {
    // молча — read-receipt не критичен
  }
}

export async function loadOlderMessages(
  channelId: string,
  list: HTMLDivElement,
): Promise<void> {
  if (uiContext.state.messagesLoadingOlder || !uiContext.state.messagesCursor)
    return;
  const cursor = uiContext.state.messagesCursor;
  // Сохраняем расстояние от низа списка ДО prepend — после ре-рендера
  // выставим scrollTop так, чтобы видимая «нижняя граница» осталась той же.
  const savedBottomOffset =
    list.scrollHeight - list.scrollTop - list.clientHeight;
  uiContext.state.messagesLoadingOlder = true;
  try {
    const data = await uiContext.httpClient.get<{
      items: Message[];
      nextCursor?: string;
    }>(
      `/api/v1/channels/${channelId}/messages?limit=50&before=${encodeURIComponent(cursor)}`,
    );
    if (uiContext.state.selectedChannelId !== channelId) return;
    const older = (data.items ?? []).slice().reverse();
    if (older.length === 0) {
      uiContext.state.messagesHasMore = false;
      uiContext.state.messagesCursor = null;
      return;
    }
    const anchor = uiContext.state.messages[0];
    mergeHistory(anchor ? [...older, anchor] : older);
    uiContext.state.windowStart = 0;
    uiContext.state.messagesCursor = data.nextCursor || null;
    uiContext.state.messagesHasMore = !!data.nextCursor;
    uiContext.state.restoreScrollBottom = null;
    uiContext.state.stickToBottom = false;
    updateMessageList();
  } catch (err) {
    uiContext.state.status = describeError(err);
  } finally {
    uiContext.state.messagesLoadingOlder = false;
  }
}

let searchDelay: ReturnType<typeof setTimeout> | undefined;

export function openMessageSearch(): void {
  const state = uiContext.state;
  const workspaceId = state.selectedWorkspaceId;
  if (!workspaceId) return;
  if (state.search.workspaceId !== workspaceId) {
    state.search = { workspaceId, query: "", hits: [], error: null, loading: false };
  }
  state.pinsPopupOpen = false;
  state.modal = "search";
  render(new Set(["modal", "pins"]));
  const input = uiContext.rootEl.querySelector<HTMLInputElement>("#search-input");
  if (input) {
    input.focus();
    input.setSelectionRange(input.value.length, input.value.length);
  }
  if (state.search.loading) void runSearch(state.search.query);
}

export async function runSearch(query: string, debounce = false): Promise<void> {
  // Invalidate an old response even if the new query is empty or still debouncing.
  clearTimeout(searchDelay);
  const token = ++uiContext.searchToken;
  const { search, selectedWorkspaceId: wsId } = uiContext.state;
  const q = query.trim();
  search.query = query;
  search.loading = !!wsId && [...q].length >= 2;
  search.hits = [];
  search.error = null;
  refreshSearchResults();
  if (!wsId || !search.loading) return;
  const current = () => token === uiContext.searchToken && uiContext.state.search === search
    && uiContext.state.selectedWorkspaceId === wsId && uiContext.state.modal === "search";
  const request = async () => {
    if (!current()) return;
    try {
      const data = await uiContext.httpClient.get<{ items: SearchHit[] }>(
        `/api/v1/workspaces/${wsId}/search?q=${encodeURIComponent(q)}&limit=25`,
      );
      if (!current()) return;
      search.hits = (data.items ?? []).filter(hit => !wasThreadDeleted(hit.channelId));
    } catch (err) {
      if (!current()) return;
      search.error = describeError(err);
    }
    search.loading = false;
    refreshSearchResults();
  };
  if (debounce) searchDelay = setTimeout(() => void request(), 200);
  else await request();
}

// Прыжок к сообщению из результатов: переключиться на канал, дождаться
// загрузки списка, попытаться найти DOM-узел и подсветить. Если
// сообщение вне первой страницы — просто переключаем канал (lazy
// pagination C.4 подгрузит при скролле вверх).
export async function jumpToSearchHit(hit: SearchHit): Promise<void> {
  uiContext.state.modal = null;
  if (hit.channelId !== uiContext.state.selectedChannelId)
    await selectChannel(hit.channelId);
  render();
  await jumpToMessage(hit.id);
}

// C.8 — in-app уведомления.

let notificationLoadRevision = 0;

export async function loadNotifications(generation?: number): Promise<void> {
  const request = ++notificationLoadRevision;
  const account = uiContext.state.me?.id;
  const previous = new Map(uiContext.state.notifications.map(n => [n.id, n.readAt]));
  const items = new Map<string, NotificationItem>();
  let cursor = "";
  try {
    do {
      const url = "/api/v1/notifications?unread=1&limit=100" + (cursor ? "&before=" + encodeURIComponent(cursor) : "");
      const page = await uiContext.httpClient.get<{items: NotificationItem[]; nextCursor?: string}>(url);
      if (request !== notificationLoadRevision || account !== uiContext.state.me?.id ||
          (generation !== undefined && generation !== uiContext.syncGeneration)) return;
      for (const n of page.items ?? []) if (!n.readAt) items.set(n.id, n);
      if (page.nextCursor === cursor) break;
      cursor = page.nextCursor ?? "";
    } while (cursor);
    // Keep events and read acknowledgments received while paging.
    for (const n of uiContext.state.notifications) {
      if (!previous.has(n.id) || previous.get(n.id) !== n.readAt) items.set(n.id, n);
    }
    uiContext.state.notifications = [...items.values()].filter(n => !wasThreadDeleted(n.payload.channelId))
      .sort((a,b) => b.createdAt.localeCompare(a.createdAt));
    readAcceptedRequests();
  } catch (error) {
    if (account === uiContext.state.me?.id) uiContext.state.status = describeError(error);
  } finally {
    queueRender("all");
  }
}

export function notificationWorkspace(item: NotificationItem): string | undefined {
  return ["mention", "mention_everyone", "reply"].includes(item.kind) ? item.payload.workspaceId : undefined;
}

export function handleIncomingNotification(p: {
  id: string;
  kind: NotificationItem["kind"];
  createdAt: string;
  payload: NotificationPayload;
}, replayed = false): void {
  // Дедуп: если уже видели (мульти-сессия одного юзера) — игнорируем.
  if (wasThreadDeleted(p.payload.channelId) || uiContext.state.notifications.some((n) => n.id === p.id)) return;
  const item: NotificationItem = {
    id: p.id,
    kind: p.kind,
    payload: p.payload,
    createdAt: p.createdAt,
  };
  // Если сообщение пришло в активный канал — юзер уже его видит,
  // не надо вешать badge и держать notification «unread». Звонкам
  // (call_incoming) приходит без channelId — их не глушим.
  const inActiveChannel =
    !!item.payload.channelId && viewingConversation(item.payload.channelId) &&
    item.kind !== "call_incoming";
  uiContext.state.notifications = [item, ...uiContext.state.notifications];
  if (inActiveChannel) void markNotificationRead(item);
  render();
  if (!inActiveChannel && !replayed) {
    maybeShowBrowserNotification(item);
  }
}

// В WebView окно за другой программой остаётся visible.
function inBackground(): boolean {
  return typeof document !== "undefined" &&
    (document.visibilityState === "hidden" || document.hasFocus?.() === false);
}

// Ordinary posts have no notification.created event. Pings and replies use
// the server's event exclusively, including its @here eligibility checks.
export function maybePlayIncomingMessage(channelId: string, message: Message, workspaceId?: string): void {
  const {me, dms, channels, blockedIds} = uiContext.state;
  if (!inBackground() || blockedIds?.has(message.authorId) ||
      !me || me.presenceMode === "dnd" || message.authorId === me.id ||
      message.kind && message.kind !== "user" || message.mentions?.includes(me.id) ||
      message.mentionEveryone || message.replyTo?.authorId === me.id ||
      channelNotifLevel(channelId, workspaceId) !== "all") return;
  const event = dms.some(dm => dm.channelId === channelId) ? "direct" : "message";
  playNotificationSound(undefined, event, channelId, message.id);
  if (!getNotificationSettings().desktopEnabled) return;
  const channel = channels.find(ch => ch.id === channelId);
  const actor = describePeer(message.authorId);
  const title = channel?.name ? `${actor} · #${channel.name}` : actor;
  // Содержимое обычных сообщений не выводим на заблокированный экран.
  void showDesktopNotification(title, t(event === "direct" ? "notif.direct" : "notif.new"), message.id, () => {
    if (uiContext.state.me?.id !== me.id) return;
    uiContext.state.modal = null;
    void openNotificationTarget(channelId, workspaceId ?? channel?.workspaceId, message.id);
  });
}

export function maybeShowBrowserNotification(item: NotificationItem): void {
  if (!inBackground()) return;
  // H.8: DnD — пользователь явно попросил не беспокоить. Подавляем
  // системные popup'ы. Badge + dropdown в UI всё равно обновятся.
  if (uiContext.state.me?.presenceMode === "dnd") return;
  // Замьюченный канал — не дёргаем системное уведомление даже на mention.
  // Звонки (call_incoming) приходят без channelId, их не глушим.
  const chId = item.payload.channelId;
  if (chId && channelNotifLevel(chId, item.payload.workspaceId) === "none") return;
  if (item.payload.actorId && uiContext.state.blockedIds?.has(item.payload.actorId)) return;
  // I.8: глобальные настройки. desktopEnabled = false — не дёргаем popup,
  // но звук всё равно проигрываем (если включён). muteEveryone — глушим
  // и popup и звук для массовых пингов.
  const settings = getNotificationSettings();
  // Wave 4: серверный kind вместо эвристики по snippet'у.
  if (settings.muteEveryone && item.kind === "mention_everyone") return;
  if (item.kind !== "call_incoming") {
    const event = item.kind === "friend_accept" || item.kind === "friend_request" ? "friend" : "mention";
    playNotificationSound(undefined, event, chId, item.payload.messageId ?? item.id);
  }
  if (!settings.desktopEnabled) return;
  const title = notificationTitle(item);
  const body = notificationBody(item);
  void showDesktopNotification(title, body, item.id, () => { void openNotification(item); });
}

export function notificationTitle(item: NotificationItem): string {
  const actor = item.payload.actorId ? describePeer(item.payload.actorId) : "—";
  switch (item.kind) {
    case "mention":
      return t("chat.ui.mentioned", { actor });
    case "mention_everyone":
      return t("chat.ui.mentionedGroup", { actor, kind: item.payload.mentionKind === "here" ? "here" : "everyone" });
    case "reply":
      return t("chat.ui.replied", { actor });
    case "call_incoming":
      return t("chat.ui.incomingCall", { actor });
    case "friend_request":
      return isAcceptedRequest(item) ? t("chat.ui.nowFriend", { actor }) : t("chat.ui.requestedFriend", { actor });
    case "friend_accept":
      return t("chat.ui.acceptedFriend", { actor });
  }
}

export function notificationBody(item: NotificationItem): string {
  if (item.kind === "call_incoming") return t("chat.ui.openCirvo");
  if (item.kind === "friend_request")
    return isAcceptedRequest(item) ? "" : t("chat.ui.incomingFriend");
  if (item.kind === "friend_accept") return "";
  return item.payload.snippet ?? "";
}

let statusWrites = Promise.resolve(true);
let manualStatusVersion = 0;
let externalStatusVersion = 0;
let pendingManualModes = 0;

function olderPresenceVersion(candidate?: string, current?: string): boolean {
  if (!candidate || !current || candidate === current) return false;
  const candidateMs = Date.parse(candidate);
  const currentMs = Date.parse(current);
  if (candidateMs !== currentMs) return candidateMs < currentMs;
  // PostgreSQL timestamps include microseconds. Date.parse retains only milliseconds.
  const fraction = (value: string) => (value.match(/\.(\d+)/)?.[1] ?? "").padEnd(9, "0");
  return fraction(candidate) < fraction(current);
}

// Серверная запись статуса (с любого устройства) — источник правды. Флаг
// autoIdle переносится целиком: idle, выставленный другим устройством
// автоматически, тоже должен возвращаться в «В сети» при активности здесь.
export function applySelfPresenceUpdate(p: { userId: string; mode: PresenceMode; customStatus?: string; updatedAt?: string; sessionId?: string; autoIdle?: boolean; presenceExpiresAt?: string | null }): void {
  const me = uiContext.state.me;
  if (!me || me.id !== p.userId || p.mode === "offline") return;
  if (olderPresenceVersion(p.updatedAt, me.updatedAt)) return;
  const external = p.sessionId !== uiContext.httpClient.getTokens()?.sessionId;
  if (external) {
    externalStatusVersion++;
    // Другое устройство написало «В сети» — юзер активен; этот таймер не должен
    // сразу уводить статус обратно в idle.
    if (p.mode === "online") uiContext.idleLastActivity = Date.now();
  }
  me.presenceExpiresAt = p.presenceExpiresAt;
  me.presenceMode = p.mode;
  me.customStatus = p.customStatus ?? "";
  // Старый GET без флага не должен затирать уже известный тип той же записи.
  me.autoIdle = p.autoIdle ?? (p.mode === "idle" && p.updatedAt === me.updatedAt && Boolean(me.autoIdle));
  if (p.updatedAt) me.updatedAt = p.updatedAt;
  syncPresenceSurfaces(me.id);
  if (external && me.autoIdle && me.presenceMode === "idle") void checkAutomaticPresence();
}

// После переподключения сокета перечитываем собственный статус: события,
// пропущенные за время обрыва, иначе так и останутся в локальном state.
export async function refreshSelfPresence(): Promise<void> {
  const userId = uiContext.state.me?.id;
  if (!userId) return;
  const client = uiContext.httpClient;
  const sessionId = client.getTokens()?.sessionId;
  let fresh: Me;
  try {
    fresh = await client.get<Me>("/api/v1/users/me");
  } catch {
    return;
  }
  if (uiContext.state.me?.id !== userId || uiContext.httpClient !== client ||
      client.getTokens()?.sessionId !== sessionId || !fresh.updatedAt) return;
  applySelfPresenceUpdate({
    userId,
    mode: fresh.presenceMode ?? "online",
    customStatus: fresh.customStatus,
    updatedAt: fresh.updatedAt,
    autoIdle: fresh.autoIdle,
    presenceExpiresAt: fresh.presenceExpiresAt,
  });
  render(new Set(["presence"]));
}

export function saveStatus(mode: PresenceMode, automatic = false, durationMinutes = 0): Promise<boolean> {
  return savePresence(durationMinutes ? { mode, durationMinutes } : { mode }, automatic ? "automatic" : "manual");
}

export function saveCustomStatus(customStatus: string): Promise<boolean> {
  return savePresence({ customStatus });
}

export type PresencePatch = { mode?: PresenceMode; customStatus?: string; durationMinutes?: number };

export function savePresence(patch: PresencePatch, source: "manual" | "editor" | "automatic" = "manual"): Promise<boolean> {
  const me = uiContext.state.me;
  if (!me) return Promise.resolve(false);
  const automatic = source === "automatic";
  const editor = source === "editor" ? uiContext.state.statusMenu : null;
  const userId = me.id;
  const client = uiContext.httpClient;
  const sessionId = client.getTokens()?.sessionId;
  const manualMode = !automatic && patch.mode !== undefined;
  if (manualMode) {
    pendingManualModes++;
    manualStatusVersion++;
    uiContext.idleLastActivity = Date.now();
  }
  const version = manualStatusVersion;
  const currentUser = () => uiContext.state.me?.id === userId && uiContext.httpClient === client &&
    client.getTokens()?.sessionId === sessionId;

  const write = async () => {
    const current = uiContext.state.me;
    if (!current || !currentUser()) return false;
    if (automatic && (version !== manualStatusVersion || pendingManualModes ||
        !current.updatedAt || automaticPresenceAction() !== patch.mode)) return false;

    const external = externalStatusVersion;
    try {
      const updated = await client.put<Pick<Me, "presenceMode" | "customStatus" | "updatedAt" | "autoIdle" | "presenceExpiresAt">>(
        "/api/v1/users/me/status",
        automatic ? { ...patch, automatic: true, expectedMode: current.presenceMode ?? "online", expectedUpdatedAt: current.updatedAt } : patch,
      );
      if (currentUser()) {
        const self = uiContext.state.me!;
        // A CAS no-op returns the current server profile. Accept its revision even if
        // a realtime event arrived during the request, unless that event is newer.
        if (olderPresenceVersion(updated.updatedAt, self.updatedAt) ||
            (!updated.updatedAt && external !== externalStatusVersion)) return true;
        self.presenceMode = updated.presenceMode ?? patch.mode ?? self.presenceMode;
        // The API omits empty custom status values.
        self.customStatus = updated.customStatus ?? "";
        self.presenceExpiresAt = updated.presenceExpiresAt;
        if (updated.updatedAt) self.updatedAt = updated.updatedAt;
        if (updated.autoIdle !== undefined) self.autoIdle = updated.autoIdle;
        syncPresenceSurfaces(userId);
        render(new Set(["presence"]));
      }
      return true;
    } catch (error) {
      if (currentUser() && (!editor || uiContext.state.statusMenu !== editor)) {
        uiContext.state.status = describeError(error);
        render(new Set(["presence", "status"]));
      }
      return false;
    }
  };
  statusWrites = statusWrites.then(write, write).finally(() => {
    if (manualMode) pendingManualModes--;
  });
  return statusWrites;
}

export function manualToggleMute(): void {
  if (isDeafened()) return;
  const muted = !(uiContext.callMgr.isActive() ? uiContext.state.callSnapshot?.muted
    : uiContext.state.voiceSnapshot?.muted ?? uiContext.voiceMgr.getSnapshot()?.muted ?? false);
  uiContext.voiceMgr.setMute(muted);
  uiContext.callMgr.setMute(muted);
  playVoiceSound(muted ? "mute" : "unmute");
  queueRender("voice", "call");
}

// K.4: deafen-toggle вынесен из hotkeys-handler в named-функцию,
// чтобы тот же handler можно было дёрнуть из кнопки в voice-strip /
// call-bar. Глушит все удалённые аудиопотоки
// и сам микрофон, чтобы «глухой» юзер физически не говорил.
export function toggleDeafen(): void {
  if (monitoringMic) return;
  uiContext._deafened = !uiContext._deafened;
  syncDeafen();
  playVoiceSound(uiContext._deafened ? "deafen" : "undeafen");
  applyPttModeToActiveSessions();
  render();
}

// Isolation is temporary. Never overwrite manual mute/deafen or moderation.
let monitoringMic = false;

function syncDeafen(): void {
  const deafened = isDeafened();
  remoteAudioRouter.setOutput({ deafened });
  uiContext.voiceMgr.setDeafened(deafened, monitoringMic);
  uiContext.callMgr.setDeafened(deafened, monitoringMic);
}

export function setMicTestIsolation(active: boolean): void {
  if (monitoringMic === active) return;
  monitoringMic = active;
  applyPttModeToActiveSessions();
  syncDeafen();
}

export function isDeafened(): boolean {
  return monitoringMic || uiContext._deafened;
}

export function updatePttIndicator(): void {
  // Прямой DOM-mutate, без render() — иначе сорвался бы фокус композера
  // при каждом keydown PTT. CSS-класс на strip управляет цветом mic-иконки.
  const isPtt = getVoiceSettings().pushToTalk;
  for (const el of uiContext.rootEl.querySelectorAll<HTMLElement>(
    ".voice-strip, .call-bar",
  )) {
    el.dataset.pttLabel = t(uiContext._pttHeld ? "voice.pttSpeaking" : "voice.pttHold");
    el.classList.toggle("ptt-mode", isPtt);
    el.classList.toggle("ptt-active", isPtt && uiContext._pttHeld);
  }
}

let conversation: string | null = null;
let pttTarget: "voice" | "call" | null = null;

function applyPttGate(): void {
  // Устанавливаем до захвата микрофона, в том числе при входящем вызове.
  // Ручное отключение и модерация обрабатываются самими менеджерами.
  const enabled = getVoiceSettings().pushToTalk;
  const open = uiContext._pttHeld;
  uiContext.voiceMgr.setPttGate(!enabled || (open && pttTarget === "voice"));
  uiContext.callMgr.setPttGate(!enabled || (open && pttTarget === "call"));
  updatePttIndicator();
}

function clearPttDelay(): void {
  if (uiContext._pttReleaseTimer !== null) clearTimeout(uiContext._pttReleaseTimer);
  uiContext._pttReleaseTimer = null;
}

function stopPtt(): void {
  clearPttDelay();
  uiContext._pttHeld = false;
  applyPttGate();
}

export function applyPttModeToActiveSessions(bindingsChanged = false): void {
  const b = getHotkeyBinding("push-to-talk");
  const { me, callSnapshot: call, voiceSnapshot: voice } = uiContext.state;
  const direct = call?.state === "active";
  const next = !me ? null : direct ? "call/" + call.callId :
    voice?.state === "active" ? "voice/" + voice.selfSessionId : null;
  const canTalk = next && b.enabled && b.chord && !isDeafened() &&
    !(direct ? call.muted : voice?.muted) && getVoiceSettings().pushToTalk;
  const target = canTalk ? (direct ? "call" : "voice") : null;
  if (bindingsChanged || next !== conversation || pttTarget !== target) {
    // Клавиша или разговор сменились. Для передачи нужно новое нажатие.
    conversation = next;
    pttTarget = target;
    releaseAllHold();
    stopPtt();
    void syncGlobalShortcuts(getHotkeyBinding, { conversation, ptt: !!pttTarget });
  } else {
    applyPttGate();
  }
}

export function pttDown(): void {
  if (!pttTarget || uiContext._capturingActionId || isDeafened()) return;
  if (document.hasFocus() && document.activeElement?.matches("input[type=password]")) return;
  clearPttDelay();
  uiContext._pttHeld = true;
  applyPttGate();
}

export function pttUp(): void {
  if (!uiContext._pttHeld || uiContext._pttReleaseTimer !== null) return;
  const delay = Math.min(2000, Math.max(0, getVoiceSettings().pttReleaseDelay | 0));
  if (delay > 0) uiContext._pttReleaseTimer = setTimeout(stopPtt, delay);
  else stopPtt();
}

export function installGlobalKeyboardShortcuts(): void {
  if (uiContext.globalShortcutsInstalled) return;
  uiContext.globalShortcutsInstalled = true;
  registerHotkeyActions();
  bindEvent(
    window,
    "keydown",
    (ev) => {
      // I.4: capture-режим в hotkeys-табе перехватывает всё первым,
      // иначе нажатие Ctrl+K сразу бы открыло Quick Switcher.
      if (maybeCaptureKey(ev)) return;
      if (ev.key === "Escape" && !ev.defaultPrevented) {
        if (uiContext.state.workspaceMenuOpen) {
          uiContext.state.workspaceMenuOpen = false;
          render();
          return;
        }
        if (uiContext.state.channelMenu) {
          uiContext.state.channelMenu = null;
          render();
          return;
        }
        if (uiContext.state.workspaceMenu) {
          uiContext.state.workspaceMenu = null;
          render();
          return;
        }
        if (uiContext.state.categoryMenu || uiContext.state.memberMenu) {
          uiContext.state.categoryMenu = null;
          uiContext.state.memberMenu = null;
          render();
          return;
        }
        if (uiContext.state.pinsPopupOpen) {
          closePinsPopup();
          return;
        }
        if (assistantProfileOpen()) {
          dismissAssistantProfile(true);
          return;
        }
        if (uiContext.state.modal) {
          const close = () => {
            uiContext.state.modal = null;
            uiContext.state.userProfileTarget = null;
            uiContext.state.userProfileData = null;
            render();
          };
          ev.preventDefault();
          if (uiContext.state.modal === "settings" && (leaveProfileCatalog() || leaveThemeCatalog())) return;
          guardSettingsExit(close);
          return;
        }
      }
      if (!uiContext.state.me) return;
      dispatchHotkeyDown(ev, globalHandles);
    },
    "bind-75902",
  );
  bindEvent(
    window,
    "keyup",
    (ev) => {
      dispatchHotkeyUp(ev);
    },
    "bind-76940",
  );
  // У локальной клавиши после Alt+Tab можно пропустить keyup. Глобальную
  // по-прежнему держим до отпускания, в том числе в другой программе.
  bindEvent(
    window,
    "blur",
    () => {
      releaseAllHold();
      if (!globalHandles("push-to-talk") && uiContext._pttHeld) stopPtt();
    },
    "bind-77155",
  );
}

export function registerHotkeyActions(): void {
  const toggleCameraWithFeedback = async () => {
    try {
      if (uiContext.voiceMgr.isActive()) await toggleCameraFromUI("voice");
      else if (uiContext.callMgr.isActive()) await toggleCameraFromUI("call");
    } catch (err) {
      uiContext.state.status = describeError(err);
      render();
    }
  };
  function voiceShortcut(id: VoiceAction, action: () => void | Promise<void>) {
    registerHotkey(id, action);
    setGlobalHandlers(id, { tap: () => {
      if (!uiContext._capturingActionId) void action();
    } });
  }
  voiceShortcut("toggle-mute", manualToggleMute);
  voiceShortcut("toggle-deafen", toggleDeafen);
  voiceShortcut("toggle-camera", toggleCameraWithFeedback);
  const toggleScreenWithFeedback = async () => {
    try {
      if (uiContext.voiceMgr.isActive())
        await toggleScreenShare(uiContext.voiceMgr);
      else if (uiContext.callMgr.isActive()) await toggleScreenShare(uiContext.callMgr);
    } catch (err) {
      setTransientStatus(describeError(err));
    }
  };
  voiceShortcut("toggle-screen-share", toggleScreenWithFeedback);
  voiceShortcut("voice-disconnect", async () => {
    if (uiContext.voiceMgr.isActive()) await uiContext.voiceMgr.leave();
  });
  registerHotkey("push-to-talk", {
    available: () => !!pttTarget,
    down: () => pttDown(),
    up: () => pttUp(),
  });
  const search = () => {
    if (uiContext.state.modal === "settings") {
      const input = uiContext.rootEl.querySelector<HTMLInputElement>("#settings-search");
      input?.focus();
      input?.select();
      return;
    }
    openMessageSearch();
  };
  registerHotkey("quick-switcher", search);
  registerHotkey("search", search);
  registerHotkey("next-channel-unread", () => navigateUnreadChannel(1));
  registerHotkey("prev-channel-unread", () => navigateUnreadChannel(-1));
  registerHotkey("mark-server-read", () => markServerRead());
  // edit-last-message: дёргает ту же логику, что и ArrowUp в композере.
  // Если кастомный chord с модификаторами — global-dispatcher сработает
  // даже из инпута (shouldIgnore разрешает Ctrl-/Meta-/Alt-комбо).
  registerHotkey("edit-last-message", () => {
    if (tryEditLastOwnMessage()) focusComposer();
  });

  setGlobalHandlers("push-to-talk", {
    down: pttDown,
    up: pttUp,
    cancel: () => { releaseAllHold(); stopPtt(); },
  });

  // Первичная синхронизация + подписка на rebind-события.
  applyPttModeToActiveSessions(true);
  onBindingChange(() => {
    applyPttModeToActiveSessions(true);
  });
  // Когда ОС сообщит об ошибке, обновить подсказку на открытой вкладке.
  setStatusChangeListener(() => {
    if (
      uiContext.state.modal === "settings" &&
      uiContext.state.settings.tab === "hotkeys"
    )
      render();
  });
}

// I.4(3): edit-last-message helper. Возвращает true если нашли своё последнее
// сообщение и переключили в edit-mode. Не зовёт ev.preventDefault — это
// делает caller (в композере / global-dispatcher).
export function tryEditLastOwnMessage(): boolean {
  const myId = uiContext.state.me?.id;
  if (!myId) return false;
  for (let i = uiContext.state.messages.length - 1; i >= 0; i--) {
    const m = uiContext.state.messages[i];
    if (m.authorId !== myId) continue;
    if (m.kind && m.kind !== "user") continue;
    if (m.deletedAt) continue;
    uiContext.state.editingMessageId = m.id;
    render();
    return true;
  }
  return false;
}

export function focusComposer(): void {
  setTimeout(() => {
    uiContext.rootEl
      .querySelector<HTMLTextAreaElement>(".send-form textarea[name=body]")
      ?.focus();
  }, 0);
}

export function navigateUnreadChannel(direction: 1 | -1): void {
  const channels = uiContext.state.channels.filter((c) => c.kind === "text");
  if (channels.length === 0) return;
  const unread = channels.filter(
    (c) => (uiContext.state.unread[c.id] ?? 0) > 0,
  );
  if (unread.length === 0) {
    setTransientStatus(t("chat.ui.noUnreadChannels"));
    return;
  }
  const curIdx = uiContext.state.selectedChannelId
    ? unread.findIndex((c) => c.id === uiContext.state.selectedChannelId)
    : -1;
  let index = direction === 1 ? 0 : unread.length - 1;
  if (curIdx >= 0)
    index = (curIdx + direction + unread.length) % unread.length;
  void selectChannel(unread[index].id);
}

export function markServerRead(): void {
  const channels = uiContext.state.channels.filter(
    (c) => (uiContext.state.unread[c.id] ?? 0) > 0,
  );
  if (channels.length === 0) {
    setTransientStatus(t("chat.ui.noUnread"));
    return;
  }
  for (const c of channels) {
    const last = uiContext.state.messages
      .filter((m) => m.channelId === c.id)
      .slice(-1)[0];
    void uiContext.httpClient
      .post(
        `/api/v1/channels/${c.id}/read`,
        last ? { messageId: last.id } : {},
      )
      .catch(() => {
        /* idempotent */
      });
    acknowledgeRead(c.id);
  }
  render();
  announceAction(t("chat.ui.markedRead", { count: channels.length }));
}

let readingSystemIdle = false;
let systemActivity: { idle: number; readAt: number } | null = null;
let automaticStatusPending = false;
let nextAutomaticRetry = 0;

function conversationActive(): boolean {
  return isConversationActive(uiContext.state.voiceSnapshot?.state, uiContext.state.callSnapshot?.state);
}

function automaticPresenceAction() {
  const me = uiContext.state.me;
  if (!me?.updatedAt || pendingManualModes) return "none";
  const now = Date.now();
  const active = hasPresenceActivity({
    windowIdleMilliseconds: now - uiContext.idleLastActivity,
    systemIdleMilliseconds: systemActivity ? systemActivity.idle + Math.max(0, now - systemActivity.readAt) : null,
    conversationActive: conversationActive(),
    thresholdMilliseconds: uiContext.IDLE_THRESHOLD_MS,
  });
  return decideAutomaticStatus({ presenceMode: me.presenceMode ?? "online", autoIdle: Boolean(me.autoIdle), active });
}

async function reconcileAutomaticPresence(): Promise<void> {
  const action = automaticPresenceAction();
  if (action === "none" || automaticStatusPending || Date.now() < nextAutomaticRetry) return;
  automaticStatusPending = true;
  const saved = await saveStatus(action, true);
  automaticStatusPending = false;
  if (!saved) nextAutomaticRetry = Date.now() + uiContext.IDLE_CHECK_INTERVAL_MS;
  const next = automaticPresenceAction();
  if (next !== "none" && next !== action) void reconcileAutomaticPresence();
}

export function notePresenceActivity(): void {
  uiContext.idleLastActivity = Date.now();
  void reconcileAutomaticPresence();
}

export async function checkAutomaticPresence(readSystemIdle = getSystemIdleMilliseconds): Promise<void> {
  const me = uiContext.state.me;
  if (!me?.updatedAt || readingSystemIdle) return;
  if (conversationActive() || Date.now() - uiContext.idleLastActivity < uiContext.IDLE_THRESHOLD_MS) {
    await reconcileAutomaticPresence();
    return;
  }
  const userId = me.id;
  const sessionId = uiContext.httpClient.getTokens()?.sessionId;
  readingSystemIdle = true;
  try {
    const idle = await readSystemIdle();
    if (uiContext.state.me?.id !== userId || uiContext.httpClient.getTokens()?.sessionId !== sessionId) return;
    systemActivity = idle === null ? null : { idle, readAt: Date.now() };
  } finally {
    readingSystemIdle = false;
  }
  await reconcileAutomaticPresence();
}

export function startIdleAutoDetect(): void {
  systemActivity = null;
  nextAutomaticRetry = 0;
  notePresenceActivity();
  if (uiContext.idleListenersAttached) return;
  uiContext.idleListenersAttached = true;
  for (const type of ["mousemove", "mousedown", "wheel", "keydown", "touchstart", "focus"] as const) {
    bindEvent(window, type, notePresenceActivity, `presence-activity-${type}`, { passive: true });
  }
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") notePresenceActivity();
  });
  uiContext.idleTimer = setInterval(() => { void checkAutomaticPresence(); }, uiContext.IDLE_CHECK_INTERVAL_MS);
}

export async function requestBrowserNotificationPermission(): Promise<void> {
  await requestNotificationPermission();
}

const pendingNotificationReads = new Set<string>();

function isAcceptedRequest(item: NotificationItem): boolean {
  return item.kind === "friend_request" && uiContext.state.friends.some(friend =>
    friend.userId === item.payload.actorId && friend.status === "accepted");
}

export function readOpenChannelNotifications(): void {
  const channel = uiContext.state.selectedChannelId;
  if (!channel || !viewingConversation(channel)) return;
  for (const item of uiContext.state.notifications) {
    if (!item.readAt && item.payload.channelId === channel) void markNotificationRead(item);
  }
}

function readAcceptedRequests(): void {
  for (const item of uiContext.state.notifications) {
    if (!item.readAt && isAcceptedRequest(item)) void markNotificationRead(item);
  }
}

export async function markNotificationRead(item: NotificationItem): Promise<void> {
  const account = uiContext.state.me?.id;
  if (!account || item.readAt || pendingNotificationReads.has(item.id)) return;
  pendingNotificationReads.add(item.id);
  try {
    await uiContext.httpClient.post(`/api/v1/notifications/${encodeURIComponent(item.id)}/read`);
    if (account !== uiContext.state.me?.id) return;
    const current = uiContext.state.notifications.find(n => n.id === item.id);
    if (!current || current.readAt) return;
    current.readAt = new Date().toISOString();

    queueRender("all");
  } catch {
    // Оставляем непрочитанным до следующего открытия списка.
  } finally {
    pendingNotificationReads.delete(item.id);
  }
}

export async function openNotification(item: NotificationItem): Promise<void> {
  uiContext.state.modal = null;
  void markNotificationRead(item);
  // Wave 3: заявки в друзья ведут на экран «Друзья» (DM-home, таб pending).
  if (item.kind === "friend_request" || item.kind === "friend_accept") {
    uiContext.state.friendsTab =
      item.kind === "friend_request" && !isAcceptedRequest(item) ? "pending" : "all";
    uiContext.state.dmMode = true;
    uiContext.state.selectedChannelId = null;
    uiContext.state.messages = [];
    render();
    void loadFriends();
    return;
  }
  if (item.kind === "call_incoming" && !item.payload.channelId) {
    enterDMMode();
    if (item.payload.actorId) await openDMWith({userId:item.payload.actorId});
    return;
  }
  await openNotificationTarget(item.payload.channelId, item.payload.workspaceId, item.payload.messageId);
}

async function openNotificationTarget(targetChannel?: string, targetWorkspace?: string, messageID?: string): Promise<void> {
  // DM-канал — workspaceId payload пустой, channelId есть. Выходим из
  // ws-режима в DM-режим и убеждаемся что state.dms загружен (иначе
  // selectChannel сработает, но имена peer'ов покажутся как uuid и
  // renderDMChannelView не найдёт peer-инфо).
  const isDM = !targetWorkspace && !!targetChannel;
  if (targetWorkspace) {
    await openWorkspaceChannel(targetWorkspace, targetChannel);
  } else {
    if (isDM) {
      uiContext.state.dmMode = true;
      if (uiContext.state.dms.length === 0) await loadDMs();
    }
    if (targetChannel && targetChannel !== uiContext.state.selectedChannelId) await selectChannel(targetChannel);
    else render();
  }
  if (messageID && targetChannel === uiContext.state.selectedChannelId) await jumpToMessage(messageID);
}

let invitesRevision = 0;

export async function loadInvites(): Promise<void> {
  const { state, httpClient } = uiContext;
  const wsId = state.selectedWorkspaceId;
  if (!wsId) return;
  const revision = ++invitesRevision;
  const snapshot = state.invites;
  const current = () => revision === invitesRevision && state === uiContext.state &&
    state.selectedWorkspaceId === wsId && httpClient === uiContext.httpClient;
  state.invitesLoading = true;
  state.invitesError = undefined;
  render();
  try {
    const data = await httpClient.get<{ items: Invite[] }>(
      `/api/v1/workspaces/${wsId}/invites`,
    );
    // A create/revoke operation or a workspace switch replaces the array.
    // Do not restore an older list over the newer local result.
    if (current() && state.invites === snapshot) state.invites = data.items ?? [];
  } catch (err) {
    if (current() && state.invites === snapshot) state.invitesError = describeError(err);
  } finally {
    if (current()) {
      state.invitesLoading = false;
      render();
    }
  }
}

let auditRevision = 0;

export async function loadAudit(): Promise<void> {
  const { state } = uiContext;
  const wsId = state.selectedWorkspaceId;
  if (!wsId) return;
  const revision = ++auditRevision;
  const current = () => revision === auditRevision && state === uiContext.state && state.selectedWorkspaceId === wsId;
  state.auditLoading = true;
  state.auditEntries = [];
  state.auditError = undefined;
  state.auditExport = undefined;
  render(new Set(["modal", "pins"]));
  try {
    const data = await uiContext.httpClient.get<{ items: AuditEntry[] }>(
      `/api/v1/workspaces/${wsId}/audit?limit=100`,
    );
    if (current()) state.auditEntries = data.items ?? [];
  } catch (err) {
    if (current()) state.auditError = describeError(err);
  } finally {
    if (current()) {
      state.auditLoading = false;
      if (state.modal === "audit") render(new Set(["modal"]));
    }
  }
}

// Pinned messages: лениво грузим список при открытии popup'а. Realtime
// `message.pinned`/`unpinned` обновляет state.channelPins на месте,
// перезагружать не нужно.
let pinsRevision = 0;

export async function loadChannelPins(channelId: string): Promise<void> {
  const { state } = uiContext;
  const revision = ++pinsRevision;
  const current = () => revision === pinsRevision && state === uiContext.state && state.channelPinsChannelId === channelId;
  state.channelPinsLoading = true;
  state.channelPinsChannelId = channelId;
  state.channelPins = [];
  state.channelPinsError = undefined;
  render(new Set(["pins"]));
  try {
    const data = await uiContext.httpClient.get<{ items: Message[] }>(
      `/api/v1/channels/${channelId}/pins`,
    );
    if (current()) state.channelPins = (data.items ?? []).map(withoutDeletedThread);
  } catch (err) {
    if (current()) state.channelPinsError = describeError(err);
  } finally {
    if (current()) {
      state.channelPinsLoading = false;
      if (state.pinsPopupOpen) render(new Set(["pins"]));
    }
  }
}

export function closePinsPopup(restoreFocus = true): void {
  uiContext.state.pinsPopupOpen = false;
  render(new Set(["pins"]));
  if (restoreFocus) uiContext.rootEl.querySelector<HTMLElement>("#open-pins")?.focus({ preventScroll: true });
}

export function togglePinsPopup(channelId: string): void {
  const state = uiContext.state;
  if (state.pinsPopupOpen) return closePinsPopup();
  state.pinsPopupOpen = true;
  if (state.channelPinsChannelId !== channelId || state.channelPinsError) {
    void loadChannelPins(channelId);
  } else {
    render(new Set(["pins"]));
  }
  uiContext.rootEl.querySelector<HTMLElement>("#pins-close")?.focus({ preventScroll: true });
}

export { renderPinsPopup } from "./activity";

export function slugify(value: string): string {
  return value
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
}

// Popup-подсказка по «/» в начале композера. Переиспользует CSS mention-popup.
export function updateSlashPopup(input: HTMLTextAreaElement): void {
  const popup = uiContext.rootEl.querySelector<HTMLDivElement>("#slash-popup");
  if (!popup) return;
  const m = /^\/([a-z]*)$/i.exec(input.value);
  if (!m) {
    popup.hidden = true;
    return;
  }
  const q = m[1].toLowerCase();
  const hits = uiContext.SLASH_COMMANDS.filter((c) => c.name.startsWith(q));
  if (hits.length === 0) {
    popup.hidden = true;
    return;
  }
  popup.innerHTML = hits
    .map(
      (c) => `
    <button type="button" class="mention-item slash-item" data-slash="${c.name}">
      <span class="slash-name">/${c.name}${c.args ? ` <span class="slash-args">${escapeHtml(c.args)}</span>` : ""}</span>
      <span class="slash-desc">${escapeHtml(c.desc)}</span>
    </button>`,
    )
    .join("");
  popup.hidden = false;
  popup.querySelectorAll<HTMLButtonElement>("[data-slash]").forEach((b) => {
    bindEvent(
      b,
      "click",
      () => {
        input.value = `/${b.dataset.slash} `;
        popup.hidden = true;
        input.focus({ preventScroll: true });
        input.setSelectionRange(input.value.length, input.value.length);
        input.dispatchEvent(new Event("input", { bubbles: true }));
      },
      "bind-93011",
    );
  });
}

let lastTypingChannel: string | null = null;

export function maybeSendTyping(): void {
  const chId = uiContext.state.selectedChannelId;
  if (!chId) return;
  const ch = uiContext.state.channels.find((c) => c.id === chId);
  // Wave 9: в тредах typing работает как в тексте. DM-каналов нет в
  // state.channels — для них ch=undefined, шлём.
  if (ch && ch.kind !== "text" && ch.kind !== "thread") return;
  const now = Date.now();
  if (lastTypingChannel === chId && now - uiContext.typingLastSentAt < uiContext.TYPING_SEND_INTERVAL_MS)
    return;
  if (uiContext.realtimeClient.send("typing.start", { channel_id: chId })) {
    lastTypingChannel = chId;
    uiContext.typingLastSentAt = now;
  }
}

export function noteTyping(channelId: string, userId: string): void {
  if (userId === uiContext.state.me?.id || uiContext.state.blockedIds.has(userId)) return;
  let perUser = uiContext.typingByChannel.get(channelId);
  if (!perUser) {
    perUser = new Map();
    uiContext.typingByChannel.set(channelId, perUser);
  }
  perUser.set(userId, Date.now() + uiContext.TYPING_TTL_MS);
  ensureTypingPrune();
  if (channelId === uiContext.state.selectedChannelId) updateTypingLine();
}

export function clearTyping(
  channelId: string | undefined,
  userId: string,
): void {
  if (!channelId) return;
  const perUser = uiContext.typingByChannel.get(channelId);
  if (!perUser) return;
  perUser.delete(userId);
  if (perUser.size === 0) uiContext.typingByChannel.delete(channelId);
  if (channelId === uiContext.state.selectedChannelId) updateTypingLine();
}

export function ensureTypingPrune(): void {
  if (uiContext.typingPruneTimer) return;
  uiContext.typingPruneTimer = setInterval(() => {
    const now = Date.now();
    let activeDirty = false;
    for (const [chId, perUser] of uiContext.typingByChannel) {
      for (const [uid, exp] of perUser) {
        if (exp <= now) {
          perUser.delete(uid);
          if (chId === uiContext.state.selectedChannelId) activeDirty = true;
        }
      }
      if (perUser.size === 0) uiContext.typingByChannel.delete(chId);
    }
    if (uiContext.typingByChannel.size === 0 && uiContext.typingPruneTimer) {
      clearInterval(uiContext.typingPruneTimer);
      uiContext.typingPruneTimer = null;
    }
    if (activeDirty) updateTypingLine();
  }, 2000);
}

export function updateTypingLine(): void {
  const el = uiContext.rootEl.querySelector<HTMLElement>("#typing-line");
  if (!el) return;
  const { selectedChannelId, selectedWorkspaceId, dmMode } = uiContext.state;
  const perUser = selectedChannelId ? uiContext.typingByChannel.get(selectedChannelId) : undefined;
  const now = Date.now();
  const names: string[] = [];
  if (perUser) {
    for (const [uid, exp] of perUser) {
      if (exp > now && !uiContext.state.blockedIds.has(uid)) names.push(describePeer(uid));
    }
  }
  const people = names.length === 0 ? ""
    : names.length === 1
      ? t("chat.typing.one", { a: names[0] })
      : names.length === 2
        ? t("chat.typing.two", { a: names[0], b: names[1] })
        : t("chat.typing.many");
  const assistant = !dmMode && selectedWorkspaceId && selectedChannelId && assistantEnabled()
    ? assistantActivity(selectedWorkspaceId, selectedChannelId) : undefined;
  for (const [kind, label, glyph] of [
    ["people", people, "users"],
    ["assistant", assistant?.label, "assistant"],
  ] as const) {
    let chip = el.querySelector<HTMLSpanElement>(`.typing-${kind}`);
    if (!label) { chip?.remove(); continue; }
    if (!chip) {
      chip = document.createElement("span");
      chip.className = `typing-chip typing-${kind}`;
      chip.innerHTML = icon(glyph, { size: 14 });
      chip.append(document.createElement("span"));
      if (kind === "people") el.prepend(chip); else el.append(chip);
    }
    const caption = chip.lastElementChild!;
    if (caption.textContent !== label) caption.textContent = label;
  }
  el.classList.toggle("active", Boolean(people || assistant));
  if (assistant) el.dataset.assistantPhase = assistant.phase;
  else delete el.dataset.assistantPhase;
}
