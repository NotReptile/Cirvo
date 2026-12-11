import { roomTransitionSounds } from "../../call/voiceChannelSounds";
import { t } from "../i18n";
import type { CallManager } from "../../call/callManager";
import type { VoiceChannelManager } from "../../call/voiceChannelManager";
import type { ApiError, HttpClient } from "../../network/httpClient";
import { isSessionRejected, isTransientError } from "../../network/httpClient";
import type { RealtimeClient } from "../../realtime/realtimeClient";
import { applyAppearance, watchSystemTheme } from "../appearance";
import { enableCallAudio, playVoiceSound } from "../notificationSettings";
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
import { escapeHtml } from "../util/html";
import { loadPublicConfig } from "./authentication";
import { handleRealtimeEvent } from "./events";
import { setTransientStatus } from "./helpers";
import { VOICE_CONNECTION_FAILED } from "../../call/mediaConfig";
import {
  applyPttModeToActiveSessions,
  readOpenChannelNotifications,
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
import { loadVoicePeek } from "./voicePeeks";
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

export function insertWsRailImg(
  slot: HTMLButtonElement,
  animatedUrl: string,
  staticUrl?: string,
): void {
  const def = staticUrl ?? animatedUrl;
  const escAnim = escapeHtml(animatedUrl);
  const escDef = escapeHtml(def);
  slot.insertAdjacentHTML(
    "afterbegin",
    `<img class="ws-rail-img" src="${escDef}" data-anim-src="${escAnim}" data-static-src="${escDef}" alt="" />`,
  );
}

export function extractFirstFrame(
  blob: Blob,
  blobUrl: string,
): Promise<string | null> {
  // I.14: APNG тоже анимированный — first frame снимается тем же canvas'ом
  // (drawImage на onload рисует первый кадр).
  if (blob.type !== "image/gif" && blob.type !== "image/apng")
    return Promise.resolve(null);
  return new Promise<string | null>((resolve) => {
    const img = new Image();
    img.onload = () => {
      try {
        const c = document.createElement("canvas");
        c.width = img.naturalWidth || 64;
        c.height = img.naturalHeight || 64;
        const ctx = c.getContext("2d");
        if (!ctx) {
          resolve(null);
          return;
        }
        ctx.drawImage(img, 0, 0);
        resolve(c.toDataURL("image/png"));
      } catch {
        resolve(null);
      }
    };
    img.onerror = () => resolve(null);
    img.src = blobUrl;
  });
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
  const gate = createConnectionGate((visible) => {
    uiContext.connState = visible ? "reconnecting" : "connected";
    syncConnectionBanner();
  });
  realtime.onConnectionStateChange((s) => gate.push(s));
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
  document.addEventListener("visibilitychange", readOpenChannelNotifications);
  callManager.subscribe((snap) => {
    const wasActive = isConversationActive(uiContext.state.voiceSnapshot?.state, uiContext.state.callSnapshot?.state);
    const next = snap.state === "idle" ? null : snap;
    const changed =
      JSON.stringify(uiContext.state.callSnapshot) !== JSON.stringify(next);
    uiContext.state.callSnapshot = next;
    if (wasActive !== isConversationActive(uiContext.state.voiceSnapshot?.state, next?.state)) notePresenceActivity();
    if (changed) queueRender("call");
    attachVoiceVideoStreams();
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
    uiContext.state.voiceSnapshot = next;
    for (const cue of roomTransitionSounds(previous, next)) playVoiceSound(cue);
    if (wasActive !== isConversationActive(next?.state, uiContext.state.callSnapshot?.state)) notePresenceActivity();
    if (!previous?.channelId && next?.channelId) applyPttModeToActiveSessions();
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
      resetPresence();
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
        dmMode: false,
        dms: [],
        dmUnreadTotal: 0,
        dmFindQuery: "",
        dmFindError: null,
        friends: [],
        blockedIds: new Set<string>(),
        revealedBlocked: new Set<string>(),
      });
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
    // Вход и начальный WebSocket-снимок могут загружать воркспейс одновременно.
    // Выбор первого воркспейса при входе не должен отменять этот снимок.
    await loadWorkspaces(uiContext.syncGeneration);
    void loadNotifications();
    void loadDMs();
    void loadFriends();
    void loadNotifPrefs();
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
  if (
    !uiContext.state.selectedWorkspaceId &&
    uiContext.state.workspaces.length > 0
  ) {
    await selectWorkspace(
      uiContext.state.workspaces[0].id,
      generation !== undefined,
    );
  }
}

export async function selectWorkspace(
  id: string,
  preserveSyncGeneration = false,
): Promise<void> {
  if (!preserveSyncGeneration) uiContext.syncGeneration += 1;
  const generation = uiContext.syncGeneration;
  uiContext.state.selectedWorkspaceId = id;
  uiContext.state.memberMenu = null;
  uiContext.state.selectedChannelId = null;
  uiContext.state.channels = [];
  uiContext.state.categories = [];
  uiContext.state.messages = [];
  uiContext.state.invitesOpen = false;
  uiContext.state.invites = [];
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
  ]);
  if (
    uiContext.state.selectedWorkspaceId !== id ||
    (preserveSyncGeneration && generation !== uiContext.syncGeneration)
  ) return;
  uiContext.state.channels = channelsResp.items ?? [];
  uiContext.state.categories = categoriesResp.items ?? [];
  // Резолвинг authorId → имя в сообщениях. Не блокируем загрузку каналов.
  void loadMembers();
  void loadUnread(id);
  void loadWsRoles(id);
  void loadAllVoicePeeks(id);
  if (uiContext.state.channels.length > 0) {
    await selectChannel(uiContext.state.channels[0].id);
  } else {
    render();
  }
}

// Прелоад участников всех voice-каналов воркспейса — чтобы под voice-каналом
// в sidebar сразу был виден список «кто в канале», без необходимости туда
// заходить. Дальше поддерживается realtime'ом через voice.joined/voice.left.
export async function loadAllVoicePeeks(
  workspaceId: string,
  generation = uiContext.syncGeneration,
): Promise<void> {
  const voiceChannels = uiContext.state.channels.filter(
    (c) => c.kind === "voice" && c.workspaceId === workspaceId,
  );
  await Promise.allSettled(voiceChannels.map(channel => loadVoicePeek(workspaceId, channel.id, generation)));
}
