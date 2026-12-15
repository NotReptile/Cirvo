import { t } from "../app/i18n";
// F.2: клиентская сторона SFU. Снимает mesh-потолок (~5): вместо N-1
// peer-connection'ов клиент держит ровно два PC с сервером —
// publisher (шлём свой звук/видео) и subscriber (получаем форвард-треки
// остальных). Сигналинг — отдельный WebSocket /sfu/ws (не realtime-relay:
// SFU сам сторона переговоров).
//
// Roster (список участников, флаги экран/камера) по-прежнему живёт в
// voiceChannelManager — он ведёт его из realtime-событий voice.joined/
// left/state. SfuSession отвечает ТОЛЬКО за медиа-плоскость и отдаёт
// remote-стримы, ключ — sessionId паблишера (сервер кладёт его в msid
// форвард-трека, браузер группирует по stream.id).
//
// Разделение на pub/sub PC исключает glare: на pub-PC offer'ит только
// клиент, на sub-PC — только сервер. Perfect-negotiation не нужен.

import type { ScreenShareQuality } from "./voiceChannelManager";
import type { ScreenSelection } from "./screenSubscriptions";
import {
  applySenderTuning,
  type ResolvedScreenShareMode,
} from "./screenShareTuning";
import { resolveSfuWsUrl } from "./sfuUrl";
import { VOICE_CONNECTION_FAILED } from "./mediaConfig";
import { publishVoiceTrack, stopVoiceTrack, type ScreenEncoding, type VoiceTrackSlots } from "./voiceTracks";

interface SfuSessionOptions {
  // Абсолютный ws(s)://… адрес SFU-сигналинга (из /api/v1/media/config).
  // Допускается и относительный путь (начинается с "/") — тогда он строится
  // от serverUrl.
  wsUrl: string;
  // Адрес сервера Cirvo (HttpClient.baseUrl); пусто в dev-режиме через прокси.
  serverUrl: string;
  getAccessToken: () => string | null;
  getTicket?: () => Promise<string | null>;
  channelId: string;
  iceServers: RTCIceServer[];
  refreshIceServers?: () => Promise<RTCIceServer[]>;
  getPublishedSlots?: () => VoiceTrackSlots;
  getScreenSelection?: () => ScreenSelection;
  getScreenEncoding?: (track: MediaStreamTrack) => ScreenEncoding | undefined;
  // Дёргается при любом изменении набора remote-треков — менеджер
  // транслирует это в emit() для UI-ререндера.
  onRemoteChange: (sessionId?: string) => void;
  onStateChange?: (state: "connected" | "reconnecting", error?: string) => void;
}

interface SignalEnvelope {
  event: string;
  payload?: unknown;
}

interface SDPPayload {
  type: string;
  sdp: string;
}

interface ICEPayload {
  candidate: RTCIceCandidateInit | null;
}

interface RemoteSlots {
  sessionId: string;
  membershipId: string;
  revision: number;
  slots: VoiceTrackSlots;
}

export class SfuSession {
  private ws: WebSocket | null = null;
  private pub: RTCPeerConnection | null = null;
  private sub: RTCPeerConnection | null = null;
  private closed = false;
  private pubMakingOffer = false;
  private pubOfferPending = false;
  private localStream: MediaStream | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private disconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectAttempts = 0;
  private reconnecting = false;
  private hasStarted = false;
  private resetting = false;
  private iceServers: RTCIceServer[];

  // ICE, пришедшие до setRemoteDescription соответствующего PC.
  private pubPendingIce: RTCIceCandidateInit[] = [];
  private subPendingIce: RTCIceCandidateInit[] = [];

  // remote-медиа по sessionId паблишера. Воспроизведение звука — в
  // remoteAudioRouter (отдельно голос и звук демонстрации), не здесь.
  private remotes = new Map<string, MediaStream>();
  private remoteSlots = new Map<string, RemoteSlots>();
  private lastScreenSelection = "";
  private appliedScreenSelection = "";

  constructor(private readonly opts: SfuSessionOptions) {
    this.iceServers = opts.iceServers;
  }

  // start открывает сокет, поднимает оба PC и ждёт установления медиасвязи.
  async start(localStream: MediaStream): Promise<void> {
    this.localStream = localStream;
    await this.connectTransport(localStream);
    if (this.closed) return;
    this.hasStarted = true;
    this.opts.onStateChange?.("connected");
  }

  private async connectTransport(localStream: MediaStream): Promise<void> {
    if (this.closed) return;
    await this.openSocket();
    if (this.closed) return;

    const config: RTCConfiguration = { iceServers: this.iceServers };
    const pub = new RTCPeerConnection(config);
    const sub = new RTCPeerConnection(config);
    this.pub = pub;
    this.sub = sub;

    pub.onicecandidate = (evt) => {
      if (pub === this.pub && evt.candidate) this.send("pub.ice", { candidate: evt.candidate.toJSON() });
    };
    sub.onicecandidate = (evt) => {
      if (sub === this.sub && evt.candidate) this.send("sub.ice", { candidate: evt.candidate.toJSON() });
    };

    // Клиент — единственный offerer на pub-PC. addTrack/removeTrack
    // (камера/экран) триггерят negotiationneeded → новый offer.
    pub.onnegotiationneeded = () => {
      if (pub !== this.pub) return;
      this.pubOfferPending = true;
      void this.renegotiatePub();
    };

    sub.ontrack = (evt) => { if (sub === this.sub) this.handleRemoteTrack(evt); };

    // Серверный datachannel (sub-PC) — нам не нужен, но без обработчика
    // браузер всё равно его примет; событие игнорируем.
    sub.ondatachannel = () => {};

    const handleState = (pc: RTCPeerConnection) => {
      if (this.closed || (pc !== this.pub && pc !== this.sub)) return;
      const state = pc.connectionState;
      if (state === "connected") {
        if (pub.connectionState === "disconnected" || sub.connectionState === "disconnected") return;
        if (this.disconnectTimer) clearTimeout(this.disconnectTimer);
        this.disconnectTimer = null;
        return;
      }
      if (state === "failed" || state === "closed") {
        this.scheduleReconnect(`peer connection ${state}`);
      } else if (state === "disconnected" && !this.disconnectTimer) {
        this.disconnectTimer = setTimeout(() => {
          this.disconnectTimer = null;
          if (pub.connectionState === "disconnected" || sub.connectionState === "disconnected") this.scheduleReconnect("peer connection disconnected");
        }, 5_000);
      }
    };
    pub.onconnectionstatechange = () => handleState(pub);
    sub.onconnectionstatechange = () => handleState(sub);

    for (const track of localStream.getTracks()) {
      publishVoiceTrack(pub, track, localStream, this.opts.getScreenEncoding?.(track));
    }
    // Если negotiationneeded по какой-то причине не выстрелил (тайминги
    // некоторых webview) — гарантируем первый offer явно.
    this.pubOfferPending = true;
    void this.renegotiatePub();
    await this.waitForConnected(pub, sub);
  }

  private waitForConnected(pub: RTCPeerConnection, sub: RTCPeerConnection): Promise<void> {
    return new Promise((resolve, reject) => {
      const started = Date.now();
      const timer = setInterval(() => {
        if (this.closed) {
          clearInterval(timer);
          reject(new DOMException(t("voice.cancelled"), "AbortError"));
          return;
        }
        if (this.ws?.readyState !== WebSocket.OPEN || pub !== this.pub || sub !== this.sub) {
          clearInterval(timer);
          reject(new Error(t(VOICE_CONNECTION_FAILED)));
          return;
        }
        if (pub.connectionState === "connected" && sub.connectionState === "connected") {
          clearInterval(timer);
          resolve();
          return;
        }
        if (["failed", "closed"].includes(pub.connectionState) || ["failed", "closed"].includes(sub.connectionState) || Date.now() - started >= 15_000) {
          clearInterval(timer);
          reject(new Error(t(VOICE_CONNECTION_FAILED)));
        }
      }, 100);
    });
  }

  getRemoteStream(sessionId: string): MediaStream | null {
    return this.remotes.get(sessionId) ?? null;
  }

  getRemoteSlots(sessionId: string): RemoteSlots | undefined {
    return this.remoteSlots.get(sessionId);
  }

  // The URL contains no participant ids. An older SFU ignores the optional
  // preference and the client still detaches audio and video locally.
  syncScreenSelection(): void {
    if (!this.opts.getScreenSelection || this.ws?.readyState !== WebSocket.OPEN) return;
    const selection = this.opts.getScreenSelection();
    const key = JSON.stringify(selection);
    if (key === this.lastScreenSelection) return;
    this.send("sub.screens", selection);
    this.lastScreenSelection = key;
  }

  get screenSelectionApplied(): boolean {
    return !!this.lastScreenSelection && this.appliedScreenSelection === this.lastScreenSelection;
  }

  // dropRemote вызывается менеджером по realtime-событию voice.left —
  // авторитетный сигнал, что участник ушёл (надёжнее, чем track.onended).
  dropRemote(sessionId: string): void {
    this.remotes.delete(sessionId);
    this.remoteSlots.delete(sessionId);
  }

  // ---- медиа-операции (зеркало действий менеджера над mesh-peers) -----------

  addTrack(track: MediaStreamTrack, stream: MediaStream, screen?: ScreenEncoding): void {
    if (!this.pub) return;
    try { publishVoiceTrack(this.pub, track, stream, screen); } catch { /* transport is closing */ }
  }

  removeTrackByRef(track: MediaStreamTrack): void {
    if (!this.pub) return;
    try { stopVoiceTrack(this.pub, track); } catch { /* transport is closing */ }
  }

  async applyVideoEncoding(track: MediaStreamTrack, quality: ScreenShareQuality, mode: ResolvedScreenShareMode): Promise<void> {
    if (!this.pub) return;
    const sender = this.pub.getSenders().find((s) => s.track === track);
    if (!sender) return;
    await applySenderTuning(sender, quality, mode);
  }

  // Для диагностики (getStats): publisher-PC шлёт наши потоки, subscriber-PC
  // принимает чужие.
  getPeerConnections(): { pub: RTCPeerConnection | null; sub: RTCPeerConnection | null } {
    return { pub: this.pub, sub: this.sub };
  }

  stop(): void {
    if (this.closed) return;
    this.closed = true;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    if (this.disconnectTimer) clearTimeout(this.disconnectTimer);
    this.reconnectTimer = null;
    this.disconnectTimer = null;
    this.closeTransport();
    this.localStream = null;
  }

  private closeTransport(): void {
    this.resetting = true;
    this.remotes.clear();
    this.remoteSlots.clear();
    this.lastScreenSelection = "";
    this.appliedScreenSelection = "";
    if (this.pub) {
      try {
        this.pub.close();
      } catch {
        /* ignore */
      }
      this.pub = null;
    }
    if (this.sub) {
      try {
        this.sub.close();
      } catch {
        /* ignore */
      }
      this.sub = null;
    }
    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        /* ignore */
      }
      this.ws = null;
    }
    this.pubPendingIce = [];
    this.subPendingIce = [];
    this.pubMakingOffer = false;
    this.pubOfferPending = false;
    this.resetting = false;
  }

  // ---- internals -----------------------------------------------------------

  private async openSocket(): Promise<void> {
    const ticket = await this.opts.getTicket?.();
    if (!ticket) throw new Error(t("voice.permissionFailed"));
    if (this.closed) return;
    return new Promise((resolve, reject) => {
      const url = new URL(resolveSfuWsUrl(this.opts.wsUrl, this.opts.serverUrl));
      url.searchParams.delete("access_token");
      url.searchParams.set("ticket", ticket);
      url.searchParams.set("channel_id", this.opts.channelId);
      if (this.opts.getScreenSelection) url.searchParams.set("screens", "manual");
      const ws = new WebSocket(url.toString());
      this.ws = ws;
      let settled = false;
      const timeout = setTimeout(() => {
        if (settled) return;
        settled = true;
        ws.close();
        reject(new Error(t(VOICE_CONNECTION_FAILED)));
      }, 10_000);
      ws.onopen = () => {
        if (settled) return;
        if (this.closed || ws !== this.ws) {
          settled = true;
          clearTimeout(timeout);
          reject(new DOMException(t("voice.cancelled"), "AbortError"));
          return;
        }
        settled = true;
        clearTimeout(timeout);
        this.syncScreenSelection();
        resolve();
      };
      ws.onerror = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        reject(new Error(t(VOICE_CONNECTION_FAILED)));
      };
      ws.onclose = () => {
        clearTimeout(timeout);
        if (!settled) {
          settled = true;
          reject(this.closed ? new DOMException(t("voice.cancelled"), "AbortError") : new Error(t(VOICE_CONNECTION_FAILED)));
          return;
        }
        if (ws === this.ws && this.hasStarted && !this.closed && !this.resetting) this.scheduleReconnect("sfu signaling closed");
      };
      ws.onmessage = (ev) => {
        if (ws === this.ws && !this.closed) void this.handleMessage(ev.data);
      };
    });
  }

  private scheduleReconnect(reason: string): void {
    if (!this.hasStarted || this.closed || this.reconnecting || this.reconnectTimer || !this.localStream) return;
    this.reconnecting = true;
    this.opts.onStateChange?.("reconnecting", reason);
    this.closeTransport();
    this.opts.onRemoteChange();
    const delay = Math.min(30_000, 500 * 2 ** this.reconnectAttempts);
    this.reconnectAttempts += 1;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      const stream = this.localStream;
      if (!stream || this.closed) return;
      void (async () => {
        if (this.opts.refreshIceServers) {
          try {
            this.iceServers = await this.opts.refreshIceServers();
          } catch {
            // Existing credentials may still be valid; try them once more.
          }
        }
        await this.connectTransport(stream);
      })()
        .then(() => {
          if (this.closed) return;
          this.reconnectAttempts = 0;
          this.reconnecting = false;
          this.opts.onStateChange?.("connected");
        })
        .catch((err) => {
          this.reconnecting = false;
          this.scheduleReconnect(err instanceof Error ? err.message : "sfu reconnect failed");
        });
    }, delay);
  }

  private async handleMessage(data: unknown): Promise<void> {
    if (typeof data !== "string") return;
    let env: SignalEnvelope;
    try {
      env = JSON.parse(data) as SignalEnvelope;
    } catch {
      return;
    }
    switch (env.event) {
      case "sub.screens.applied": {
        const ack = env.payload as ScreenSelection | undefined;
        if (typeof ack?.all === "boolean" && Array.isArray(ack.sessionIds) &&
            ack.sessionIds.every(id => typeof id === "string")) {
          this.appliedScreenSelection = JSON.stringify({ all: ack.all, sessionIds: ack.sessionIds.sort() });
        }
        break;
      }
      case "pub.answer":
        await this.onPubAnswer(env.payload as SDPPayload);
        break;
      case "sub.offer":
        await this.onSubOffer(env.payload as SDPPayload);
        break;
      case "pub.ice":
        await this.onIce(this.pub, (env.payload as ICEPayload)?.candidate, this.pubPendingIce);
        break;
      case "sub.ice":
        await this.onIce(this.sub, (env.payload as ICEPayload)?.candidate, this.subPendingIce);
        break;
      case "track.slots": {
        const payload = env.payload as RemoteSlots | undefined;
        if (!payload?.sessionId || !payload.slots || !Number.isSafeInteger(payload.revision) ||
            payload.revision <= (this.remoteSlots.get(payload.sessionId)?.revision ?? 0)) break;
        this.remoteSlots.set(payload.sessionId, payload);
        this.opts.onRemoteChange(payload.sessionId);
        break;
      }
    }
  }

  private async renegotiatePub(): Promise<void> {
    const pub = this.pub;
    if (!pub || this.closed) return;
    // Пере-offer только из stable — иначе уже идут переговоры, браузер
    // дёрнет negotiationneeded повторно по их завершении.
    if (!this.pubOfferPending || this.pubMakingOffer || pub.signalingState !== "stable") return;
    try {
      this.pubMakingOffer = true;
      this.pubOfferPending = false;
      const slots = this.opts.getPublishedSlots?.();
      const offer = await pub.createOffer();
      if (this.pub !== pub) return;
      await pub.setLocalDescription(offer);
      if (this.pub === pub && pub.localDescription) {
        this.send("pub.offer", { type: "offer", sdp: pub.localDescription.sdp, slots });
      }
    } catch {
      /* ignore — PC мог закрыться */
    } finally {
      if (this.pub === pub) this.pubMakingOffer = false;
    }
  }

  private async onPubAnswer(payload: SDPPayload): Promise<void> {
    const pub = this.pub;
    if (!pub || !payload?.sdp) return;
    try {
      await pub.setRemoteDescription({ type: "answer", sdp: payload.sdp });
      if (this.pub !== pub) return;
      await this.drain(pub, this.pubPendingIce);
      if (this.pub === pub) await this.renegotiatePub();
    } catch {
      /* ignore */
    }
  }

  private async onSubOffer(payload: SDPPayload): Promise<void> {
    const sub = this.sub;
    if (!sub || !payload?.sdp) return;
    try {
      await sub.setRemoteDescription({ type: "offer", sdp: payload.sdp });
      if (this.sub !== sub) return;
      await this.drain(sub, this.subPendingIce);
      const answer = await sub.createAnswer();
      await sub.setLocalDescription(answer);
      if (this.sub === sub && sub.localDescription) {
        this.send("sub.answer", { type: "answer", sdp: sub.localDescription.sdp });
      }
    } catch {
      /* ignore */
    }
  }

  private async onIce(
    pc: RTCPeerConnection | null,
    candidate: RTCIceCandidateInit | null | undefined,
    pending: RTCIceCandidateInit[]
  ): Promise<void> {
    if (!pc || !candidate) return;
    if (!pc.remoteDescription) {
      pending.push(candidate);
      return;
    }
    try {
      await pc.addIceCandidate(candidate);
    } catch {
      /* ignore */
    }
  }

  private async drain(pc: RTCPeerConnection, pending: RTCIceCandidateInit[]): Promise<void> {
    const items = pending.splice(0, pending.length);
    for (const c of items) {
      try {
        await pc.addIceCandidate(c);
      } catch {
        /* ignore */
      }
    }
  }

  private handleRemoteTrack(evt: RTCTrackEvent): void {
    // streamID форвард-трека = sessionId паблишера (сервер ставит его
    // в msid). Без stream'а трек не сопоставить участнику — пропускаем.
    const sessionId = evt.streams[0]?.id;
    if (!sessionId) return;

    let rs = this.remotes.get(sessionId);
    if (!rs) {
      rs = new MediaStream();
      this.remotes.set(sessionId, rs);
    }
    const previous = rs.getTracks().find(track => track.id === evt.track.id);
    if (previous && previous !== evt.track) rs.removeTrack(previous);
    if (previous !== evt.track) rs.addTrack(evt.track);
    // Сервер при unpublish'е (паблишер выключил камеру/экран) убирает
    // трек через renegotiation → трек переходит в ended.
    evt.track.addEventListener("ended", () => {
      rs.removeTrack(evt.track);
      if (this.remotes.get(sessionId) === rs) this.opts.onRemoteChange(sessionId);
    }, { once: true });
    this.opts.onRemoteChange(sessionId);
  }

  private send(event: string, payload: unknown): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ event, payload }));
    }
  }
}
