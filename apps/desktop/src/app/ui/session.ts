import { createRoomSoundTracker } from "../../call/voiceChannelSounds";
import { wasThreadDeleted } from "./threadState";
import { t } from "../i18n";
import type { CallManager } from "../../call/callManager";
import type { VoiceChannelManager } from "../../call/voiceChannelManager";
import type { ApiError, HttpClient } from "../../network/httpClient";
import { isSessionRejected, isTransientError } from "../../network/httpClient";
import type { RealtimeClient } from "../../realtime/realtimeClient";
import { applyAppearance, selectServerLook, watchSystemTheme } from "../appearance";
import { watchLookSchedule } from "../lookSchedule";
import { enableCallAudio, playActivitySound, playRoomSound, playShareTransition } from "../notificationSettings";
import { describeError } from "../errors";
import { isConversationActive, resetPresence } from "../presence";
import { installQaHarness } from "../qaHarness";
import { queueRender, setRenderer } from "../runtime";
import { uiContext } from "../state";
import { installTooltips } from "../tooltips";
import type {
  Channel,
  ChannelCategory,
  Me,
  Workspace,
} from "../types";
import { loadPublicConfig } from "./authentication";
import { handleRealtimeEvent } from "./events";
import { observeConversationReads, resetConversationReads } from "./conversationRead";
import { setTransientStatus } from "./helpers";
import { beginWorkspaceLoad, finishWorkspaceLoad, rememberChannel, workspaceTarget } from "./workspaceNavigation";
import { VOICE_CONNECTION_FAILED } from "../../call/mediaConfig";
import {
  applyPttModeToActiveSessions,
  initUpdateCheck,
  installGlobalKeyboardShortcuts,
  loadDMs,
  loadFriends,
  loadMembers,
  loadNotifPrefs,
  loadNotifications,
  loadUnread,
  notePresenceActivity,
  refreshSelfPresence,
  selectChannel,
  startIdleAutoDetect,
} from "./loaders";
import { render, syncConnectionBanner } from "./renderer";
import { createConnectionGate } from "../../realtime/connectionGrace";
import { installNativeGuards, loadWsRoles } from "./shell";
import { applyAppearanceSnapshot, profileAppearanceRevision, resetProfileAppearance } from "./profileAppearance";
import { attachVoiceVideoStreams } from "./voiceView";
import { stopMicTest } from "./voiceSettings";
import { stopClientUpdates } from "./clientUpdates";
import { loadVoicePeek, refreshVoicePeeks } from "./voicePeeks";
import { loadWorkspaceCapabilities, workspaceCapabilities, channelCapabilities } from "./capabilities";

export function saveCollapsedCategories(): void {
  try {
    localStorage.setItem(
      uiContext.COLLAPSED_CATEGORIES_KEY,
      JSON.stringify(Array.from(uiContext.state.collapsedCategories)),
    );
  } catch {
    /* quota / disabled */
  }
}

export function renderApp(
  container: HTMLElement,
  http: HttpClient,
  realtime: RealtimeClient,
  callManager: CallManager,
  voiceManager: VoiceChannelManager,
): void {
  uiContext.rootEl = container;
  setRenderer(render);
  uiContext.httpClient = http;
  uiContext.realtimeClient = realtime;
  uiContext.callMgr = callManager;
  uiContext.voiceMgr = voiceManager;
  if (import.meta.env.DEV)
    installQaHarness({
      state: uiContext.state,
      render,
      event: handleRealtimeEvent,
      setTokens: (tokens) => uiContext.httpClient.setTokens(tokens),
    });

  // I.5: применяем тему/density/accent ДО первого рендера, иначе мерцает
  // дефолтная dark-тема пока юзер настроил light. watchSystemTheme нужен
  // для режима "auto" — переключаться при смене OS-темы.
  selectServerLook(http.baseUrl || window.location.origin);
  watchLookSchedule(() => {
    if (uiContext.state.modal === "settings" && uiContext.state.settings.tab === "appearance") render();
  });
  applyAppearance();
  watchSystemTheme();
  enableCallAudio();

  installGlobalKeyboardShortcuts();
  installTooltips();
  installNativeGuards();
  realtime.subscribe(handleRealtimeEvent);
  // Индикатор соединения. Realtime v2 сам присылает replay либо
  // sync.required; полный REST-resync запускается только во втором случае.
  // Плашка появляется только если обрыв длится дольше grace-периода, и
  // обновляется точечно: полный render() сбрасывал бы полноэкранный режим
  // стрима, открытые настройки и текст в поле ввода.
  const canNotify = () => !!uiContext.state.me && uiContext.state.me.presenceMode !== "dnd" && !!http.getTokens();
  let connected = false, announcedLoss = false;
  const gate = createConnectionGate((visible) => {
    uiContext.connState = visible ? "reconnecting" : "connected";
    if (visible && connected && canNotify()) {
      playActivitySound("lost");
      announcedLoss = true;
    }
    syncConnectionBanner();
  });
  realtime.onConnectionStateChange((s) => {
    if (s === "connected") {
      if (announcedLoss && canNotify()) playActivitySound("restored");
      announcedLoss = false;
      connected = true;
    } else if (s === "offline" || s === "connecting") {
      connected = announcedLoss = false;
    }
    gate.push(s);
  });
  // После переподключения статус мог измениться без нас (другое устройство,
  // пропущенные события): сверяем себя с сервером.
  realtime.onConnectionStateChange((s) => {
    if (s === "connected" && uiContext.state.me) void refreshSelfPresence();
  });
  const nudgeReconnect = () => {
    if (document.visibilityState !== "hidden") realtime.reconnectNow();
  };
  window.addEventListener("online", nudgeReconnect);
  document.addEventListener("visibilitychange", nudgeReconnect);
  observeConversationReads();
  callManager.subscribe((snap) => {
    const wasActive = isConversationActive(uiContext.state.voiceSnapshot?.state, uiContext.state.callSnapshot?.state);
    const next = snap.state === "idle" ? null : snap;
    const changed =
      JSON.stringify(uiContext.state.callSnapshot) !== JSON.stringify(next);
    playShareTransition(uiContext.state.callSnapshot, next);
    if (uiContext.state.callSnapshot?.callId && uiContext.state.callSnapshot.callId !== next?.callId) stopMicTest();
    const previous = uiContext.state.callSnapshot;
    uiContext.state.callSnapshot = next;
    if (previous?.callId !== next?.callId || previous?.state !== next?.state || previous?.muted !== next?.muted) {
      applyPttModeToActiveSessions();
    }
    if (wasActive !== isConversationActive(uiContext.state.voiceSnapshot?.state, next?.state)) notePresenceActivity();
    if (changed) queueRender("call");
    attachVoiceVideoStreams();
  });
  const roomSounds = createRoomSoundTracker(cue => {
    if ((cue.event === "otherJoin" || cue.event === "otherLeave") && !canNotify()) return;
    playRoomSound(cue);
  });
  voiceManager.subscribe((snap) => {
    if ((snap.state === "joining" || snap.state === "active") && uiContext.state.status === t(VOICE_CONNECTION_FAILED)) {
      setTransientStatus("");
    }
    const previous = uiContext.state.voiceSnapshot;
    const wasActive = isConversationActive(previous?.state, uiContext.state.callSnapshot?.state);
    const next = snap.state === "idle" ? null : snap;
    const changed =
      JSON.stringify(previous) !== JSON.stringify(next);
    if (previous?.selfSessionId && previous.selfSessionId !== next?.selfSessionId) stopMicTest();
    uiContext.state.voiceSnapshot = next;
    const workspaceId = uiContext.state.selectedWorkspaceId;
    if (workspaceId && previous?.channelId && previous.channelId !== next?.channelId &&
        (previous.participants.some(p => p.bot === "music") ||
         uiContext.state.voicePeekAll[previous.channelId]?.some(p => p.bot === "music"))) {
      // Outside the call both views use the sidebar roster. Keep a live idle
      // bot, but repair a stale entry even if its departure was missed offline.
      void loadVoicePeek(workspaceId, previous.channelId, uiContext.syncGeneration, true).catch(() => undefined);
    }
    roomSounds(next);
    playShareTransition(previous, next);
    if (wasActive !== isConversationActive(next?.state, uiContext.state.callSnapshot?.state)) notePresenceActivity();
    if (previous?.selfSessionId !== next?.selfSessionId || previous?.state !== next?.state || previous?.muted !== next?.muted) {
      applyPttModeToActiveSessions();
    }
    if (next?.channelId && previous?.channelId && next.channelId !== previous.channelId &&
        previous.channelId === uiContext.state.selectedChannelId &&
        uiContext.state.channels.some((ch) => ch.id === next.channelId)) {
      void selectChannel(next.channelId);
    }
    if (changed) queueRender("voice", "channels");
    attachVoiceVideoStreams();
  });
  http.onTokensChanged((tokens) => {
    if (!tokens) {
      stopClientUpdates();
      stopMicTest();
      resetPresence();
      resetConversationReads();
      resetProfileAppearance();
      uiContext.userNoteCache.clear();
      workspaceCapabilities.clear();
      channelCapabilities.clear();
      Object.assign(uiContext.state, {
        me: null,
        bootError: null,
        workspaces: [],
        selectedWorkspaceId: null,
        channels: [],
        categories: [],
        selectedChannelId: null,
        messages: [],
        editingMessageId: null,
        attachmentDrafts: new Map(),
        invitesOpen: false,
        invites: [],
        memberMenu: null,
        modal: null,
        members: [],
        pinsPopupOpen: false,
        channelPins: [],
        channelPinsLoading: false,
        channelPinsChannelId: null,
        notifications: [],
        notifPrefs: { channels: {}, workspaces: {} },
        unread: {},
        dmMode: false,
        dms: [],
        dmUnreadTotal: 0,
        dmFindQuery: "",
        dmFindError: null,
        friends: [],
        friendsTab: "all",
        friendAddOpen: false,
        friendAddPending: false,
        friendAddError: null,
        friendAddOk: null,
        blockedIds: new Set<string>(),
        revealedBlocked: new Set<string>(),
      });
      applyPttModeToActiveSessions();
      render();
      void loadPublicConfig();
    }
  });

  void loadPublicConfig();
  if (http.getTokens()) {
    void bootstrapSession();
  } else {
    render();
  }
}

export async function bootstrapSession(): Promise<void> {
  try {
    uiContext.state.status = t("profile.loading");
    render();
    const appearanceStarted = profileAppearanceRevision();
    const me = await uiContext.httpClient.get<Me>("/api/v1/users/me");
    uiContext.state.me = applyAppearanceSnapshot(me.id, me, appearanceStarted);
    if (uiContext.state.me.mustChangePassword) {
      // Временный пароль: остальной API закрыт, показываем экран смены пароля.
      uiContext.state.status = "";
      uiContext.state.bootError = null;
      render();
      return;
    }
    startIdleAutoDetect();
    void loadNotifPrefs();
    // Вход и начальный WebSocket-снимок могут загружать воркспейс одновременно.
    // Выбор первого воркспейса при входе не должен отменять этот снимок.
    await loadWorkspaces(uiContext.syncGeneration);
    void loadNotifications();
    void loadDMs();
    void loadFriends();
    void initUpdateCheck();
    uiContext.state.status = "";
    uiContext.state.bootError = null;
    render();
  } catch (err) {
    uiContext.state.status = "";
    if (isSessionRejected(err)) {
      // Сервер отклонил сессию (401/403): токены просрочены, отозваны или аккаунт заблокирован.
      await uiContext.httpClient.logout();
      uiContext.state.authError = describeError(err);
    } else {
      // Нет связи, таймаут или сбой сервера: сессия жива, выходить нельзя.
      const transient = isTransientError(err);
      // Профиль мог уже загрузиться, а список воркспейсов нет: при временном
      // сбое сбрасываем его, иначе экран «Сервер недоступен» (он показывается
      // только без профиля) не появится, и «Повторить» останется недоступной.
      if (transient) uiContext.state.me = null;
      if (!uiContext.state.me) {
        const status = (err as ApiError | null)?.status ?? 0;
        uiContext.state.bootError =
          status >= 500
            ? t("network.serverRestart", { status })
            : describeError(err);
      } else {
        // Профиль есть, а один из запросов загрузки вернул ошибку (не сбой
        // связи): оболочка остаётся доступной, причину показываем в статусе.
        setTransientStatus(describeError(err));
      }
    }
    render();
  }
}

export async function loadWorkspaces(generation?: number): Promise<void> {
  const data = await uiContext.httpClient.get<{ items: Workspace[] }>(
    "/api/v1/workspaces",
  );
  if (generation !== undefined && generation !== uiContext.syncGeneration)
    return;
  uiContext.state.workspaces = data.items ?? [];
  if (
    uiContext.state.selectedWorkspaceId &&
    !uiContext.state.workspaces.some(
      (w) => w.id === uiContext.state.selectedWorkspaceId,
    )
  ) {
    uiContext.state.selectedWorkspaceId = null;
  }
  // Sync needs an initial workspace. An explicit invite will select its own
  // workspace and channel without briefly opening the first conversation.
  if (
    generation !== undefined && !uiContext.state.selectedWorkspaceId &&
    uiContext.state.workspaces.length > 0
  ) {
    await selectWorkspace(uiContext.state.workspaces[0].id, true);
  }
}

export async function selectWorkspace(
  id: string,
  preserveSyncGeneration = false,
  targetChannel?: string,
): Promise<void> {
  if (!preserveSyncGeneration) {
    uiContext.syncGeneration += 1;
    uiContext.state.dmMode = false;
    uiContext.state.dmFindError = null;
  }
  const generation = uiContext.syncGeneration;
  rememberChannel();
  beginWorkspaceLoad(generation);
  uiContext.state.selectedWorkspaceId = id;
  uiContext.state.memberMenu = null;
  uiContext.state.selectedChannelId = null;
  uiContext.state.channels = [];
  uiContext.state.categories = [];
  uiContext.state.messages = [];
  uiContext.state.invitesOpen = false;
  uiContext.state.invites = [];
  uiContext.state.invitesLoading = false;
  uiContext.state.invitesError = undefined;
  uiContext.state.members = [];
  uiContext.state.unread = {};
  uiContext.state.wsRoles = [];
  uiContext.userColorCache = null;
  uiContext.state.voicePeekAll = {};
  render();
  // J.5: каналы и категории тянем параллельно — оба нужны для рендера sidebar.
  const [channelsResp, categoriesResp] = await Promise.all([
    uiContext.httpClient.get<{ items: Channel[] }>(
      `/api/v1/workspaces/${id}/channels`,
    ),
    uiContext.httpClient
      .get<{ items: ChannelCategory[] }>(`/api/v1/workspaces/${id}/categories`)
      .catch(() => ({ items: [] })),
    loadWorkspaceCapabilities(id),
  ]).catch((error: unknown) => {
    finishWorkspaceLoad(generation);
    if (generation === uiContext.syncGeneration) render();
    throw error;
  });
  finishWorkspaceLoad(generation);
  if (uiContext.state.selectedWorkspaceId !== id || generation !== uiContext.syncGeneration) return;
  uiContext.state.channels = (channelsResp.items ?? []).filter(c => !wasThreadDeleted(c.id));
  uiContext.state.categories = categoriesResp.items ?? [];
  // Резолвинг authorId → имя в сообщениях. Не блокируем загрузку каналов.
  void loadMembers();
  void loadUnread(id);
  void loadWsRoles(id);
  void loadAllVoicePeeks(id);
  if (uiContext.state.dmMode) return;
  const target = workspaceTarget(id, targetChannel);
  if (target) await selectChannel(target.id);
  else render();
}

// Прелоад участников всех voice-каналов воркспейса — чтобы под voice-каналом
// в sidebar сразу был виден список «кто в канале», без необходимости туда
// заходить. Realtime обновляет состав, состояние звука и модерацию.
export async function loadAllVoicePeeks(
  workspaceId: string,
  generation = uiContext.syncGeneration,
): Promise<void> {
  await refreshVoicePeeks(workspaceId, generation);
}
