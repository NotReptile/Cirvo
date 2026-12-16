import type { ChannelSoundSettings } from "./voiceChannelSounds";
import { VoiceAudioPublisher, type VoiceAudioFlags } from "./voiceAudioStatus";
import { t } from "../app/i18n";
import type { HttpClient } from "../network/httpClient";
import type { RealtimeClient, RealtimeEvent } from "../realtime/realtimeClient";
import { buildAudioConstraints, buildVideoConstraints, getVoiceSettings } from "./voiceSettings";
import { ScreenSubscriptions } from "./screenSubscriptions";
import { applySenderTuning, tuneScreenReceiver, type ScreenShareOptions, type ScreenShareQualityLike } from "./screenShareTuning";
import { ScreenShareSession } from "./screenShareSession";
import { VideoStatsCollector, type VideoStatsSnapshot } from "./videoStats";
import { collectVoiceLinks, type ConnectionStats } from "./connectionStats";
import { wrapMicStream, type MicPipeline } from "./denoiser";
import { wrapCameraTrack, type CameraPipeline } from "./videoEffects";
import { SfuSession } from "./sfuSession";
import { MEDIA_CONFIG_UNAVAILABLE } from "./mediaConfig";
import { PeerRecovery } from "./peerRecovery";
import { publishVoiceTrack, stopVoiceTrack, type VoiceTrackSlots, type VoiceVideoSlot } from "./voiceTracks";
import { VOICE_MESH_RESTRICTED, readVoiceModeration, withVoiceModeration, type VoiceModerationFlags, type VoiceModerationState } from "./voiceModeration";

// Voice-канал. Multi-peer mesh поверх отдельного `voice.*` сигналинга
// (не `call.*` — иначе 1-к-1 CallManager подхватывает mesh-offer как
// входящий звонок и показывает уведомление с UUID). Каждый участник
// держит свою RTCPeerConnection с каждым другим.
//
// При входе: POST /voice/join, для каждого из текущих участников шлём
// voice.offer (мы — caller для них). Когда новый человек заходит —
// он шлёт нам offer, мы отвечаем answer. На выходе закрываем все PC
// + шлём voice.hangup каждому.
//
// Предел ~5 (константа сервера). Выше уйдём на SFU (F.2).

export interface VoiceParticipant extends VoiceModerationFlags, VoiceAudioFlags {
  userId: string;
  sessionId: string;
  membershipId?: string;
  bot?: string;
  username: string;
  displayName?: string;
  joinedAt: string;
  // Транслируется через `voice.state` (peer сообщает, что у него
  // активна демонстрация экрана). Receiver не может вывести это из
  // MediaStreamTrack — нужен отдельный сигналинг.
  screenSharing?: boolean;
  // A published screen is visible in the roster before this viewer opts in.
  watchingScreen?: boolean;
  cameraOn?: boolean;
  // id аудио-трека системного звука демонстрации (если участник его шлёт).
  // Нужен, чтобы отделить его от голоса: оба едут в одном стриме участника.
  screenAudioTrackId?: string | null;
  microphoneTrackId?: string | null;
  cameraTrackId?: string | null;
  screenVideoTrackId?: string | null;
}

export interface RemoteAudioTracks {
  voice: MediaStreamTrack | null;
  screen: MediaStreamTrack | null;
}

export type VoiceState = "idle" | "joining" | "active" | "media-reconnecting" | "leaving";

export type ScreenShareQuality = ScreenShareQualityLike;

export interface VoiceSnapshot extends ChannelSoundSettings {
  channelId: string | null;
  pendingChannelId?: string | null;
  participants: VoiceParticipant[];
  selfSessionId: string | null;
  muted: boolean;
  cameraOn: boolean;
  screenSharing: boolean;
  state: VoiceState;
  error: string | null;
}

interface JoinResponse extends ChannelSoundSettings {
  channelId: string;
  workspaceId?: string;
  self: VoiceParticipant;
  others: VoiceParticipant[];
  leaseOwner?: string;
}

interface IceServersResponse {
  iceServers: RTCIceServer[];
  // F.2: непустой → деплой с SFU, медиа гоним через него вместо mesh.
  sfuUrl?: string;
}

interface RelayPayload {
  call_id: string;
  from_user_id?: string;
  from_session_id?: string;
  target_user_id?: string;
  target_session_id?: string;
  channel_id?: string;
  sdp?: RTCSessionDescriptionInit & { negotiationId?: string };
  candidate?: RTCIceCandidateInit;
  reason?: string;
  state?: PeerStatePayload;
}

interface PeerStatePayload {
  watch_screen?: boolean;
  self_muted?: boolean;
  self_deafened?: boolean;
  screen_sharing?: boolean;
  camera_on?: boolean;
  screen_audio_track_id?: string | null;
  microphone_track_id?: string | null;
  camera_track_id?: string | null;
  screen_video_track_id?: string | null;
  membership_id?: string;
  camera_mid?: string;
  screen_video_mid?: string;
  microphone_mid?: string;
  screen_audio_mid?: string;
}

interface VoiceEventPayload extends VoiceModerationFlags {
  channelId: string;
  userId: string;
  sessionId: string;
  membershipId?: string;
  bot?: string;
  username?: string;
  displayName?: string;
  joinedAt?: string;
}

type Listener = (snap: VoiceSnapshot) => void;

interface PeerEntry {
  pc: RTCPeerConnection;
  // Set by the remote viewer. Legacy peers receive all tracks.
  wantsScreen: boolean;
  callId: string;
  remoteStream: MediaStream;
  remoteTracksByMid: Map<string, MediaStreamTrack>;
  pendingCandidates: RTCIceCandidateInit[];
  recovery: PeerRecovery;
  negotiationQueue: Promise<void>;
  negotiationId?: string;
  // Polite-side: только caller (тот, кто создаёт peer первым через
  // dialPeer()) считается impolite — он не уступает в коллизии.
  // Receiver (peer создан в handleOffer) — polite, в коллизии откатывает
  // свой offer. Это снимает race-condition при двустороннем
  // одновременном renegotiate (например, если оба разом включают камеру).
  polite: boolean;
}

const IDLE: VoiceSnapshot = {
  channelId: null,
  participants: [],
  selfSessionId: null,
  muted: false,
  cameraOn: false,
  screenSharing: false,
  state: "idle",
  error: null
};

export class VoiceChannelManager {
  private rosterTimer?: ReturnType<typeof setInterval>;
  private rosterRead?: JoinResponse;
  private rosterResult?: Promise<void>;
  private rosterRevision = 0;
  private snapshot: VoiceSnapshot = { ...IDLE };
  private listeners = new Set<Listener>();
  private localStream: MediaStream | null = null;
  // N.4: pipeline Cirvo-шумодава. Владеет raw mic-стримом и AudioContext'ом;
  // localStream выше — это pipeline.stream (для off/browser он же raw).
  private micPipeline: MicPipeline | null = null;
  // Wave 9: pipeline эффекта камеры (размытие фона). Владеет raw-track'ом;
  // cameraTrack ниже — это pipeline.track (для effect=none он же raw).
  private cameraPipeline: CameraPipeline | null = null;
  private cameraTrack: MediaStreamTrack | null = null;
  private readonly share = new ScreenShareSession();
  private readonly screens = new ScreenSubscriptions(false);
  private get screenTrack() { return this.share.track; }
  private get screenAudioTrack() { return this.share.audioTrack; }
  private get screenEncoding() { return this.share.encoding; }
  // PTT-гейт: false = звук временно перекрыт (клавиша push-to-talk не зажата).
  // Отделён от snapshot.muted — в PTT-режиме микрофон визуально «включён»
  // (Discord-стиль), а передача гейтится этим флагом.
  private pttGateOpen = true;
  private deafened = false;
  private pickingCamera = false;
  private readonly videoStreams = new WeakMap<MediaStreamTrack, MediaStream>();
  private readonly pendingStates = new Map<string, { channelId: string; state: PeerStatePayload }>();
  private iceServers: RTCIceServer[] | null = null;
  private peers = new Map<string, PeerEntry>(); // key = peer sessionId
  // F.2: SFU-режим. sfuUrl приходит из /api/v1/ice-servers; если он есть,
  // медиа идёт через `sfu` (один pub + один sub PC), а mesh-peers пустует.
  // Ростер и realtime-события (voice.joined/left/state) общие для обоих
  // режимов — их ведёт этот менеджер, не транспорт.
  private sfuUrl: string | null = null;
  private sfu: SfuSession | null = null;
  private unsubscribe: (() => void) | null = null;
  private unsubscribeConnection: (() => void) | null = null;
  private membership: JoinResponse | null = null;
  private readonly leaseOwner = globalThis.crypto?.randomUUID?.();
  private readonly rosterAudio: VoiceAudioPublisher;
  private changing: Promise<void> | null = null;
  private leaving: Promise<void> | null = null;
  private cancelMediaConnect?: () => void;
  private syncRequested = false;
  private mediaEpoch = 0;

  // Streams для UI: локальное превью + remote-stream по sessionId.
  // Возвращаем объекты-ссылки, чтобы UI после render() мог attach их
  // в созданные <video> элементы через .srcObject.
  getLocalStream(): MediaStream | null {
    return this.localStream;
  }
  getRemoteStream(sessionId: string): MediaStream | null {
    if (this.sfu) return this.sfu.getRemoteStream(sessionId);
    return this.peers.get(sessionId)?.remoteStream ?? null;
  }

  getLocalVideoStream(slot: VoiceVideoSlot): MediaStream | null {
    return this.videoStream(slot === "camera" ? this.cameraTrack : this.screenTrack);
  }

  getRemoteVideoStream(sessionId: string, slot: VoiceVideoSlot): MediaStream | null {
    const participant = this.snapshot.participants.find(p => p.sessionId === sessionId);
    if (slot === "screen" && participant?.watchingScreen === false) return null;
    const stream = this.getRemoteStream(sessionId);
    if (!participant || !stream) return null;
    const tracks = stream.getVideoTracks().filter(track => track.readyState !== "ended");
    const id = slot === "camera" ? participant.cameraTrackId : participant.screenVideoTrackId;
    if (id !== undefined) {
      const byMid = this.meshTrack(sessionId, slot === "camera" ? "camera_mid" : "screen_video_mid");
      return id ? this.videoStream(tracks.find(track => track.id === id) ?? byMid) : null;
    }
    // Older senders specify the mode, but can publish only one video.
    const legacyMode = slot === "camera" ? participant.cameraOn : participant.screenSharing;
    return legacyMode && tracks.length === 1 ? this.videoStream(tracks[0]) : null;
  }

  private videoStream(track?: MediaStreamTrack | null): MediaStream | null {
    if (!track || track.readyState === "ended") return null;
    let stream = this.videoStreams.get(track);
    if (!stream) {
      stream = new MediaStream([track]);
      this.videoStreams.set(track, stream);
    }
    return stream;
  }

  updateRemoteScreenPlayout(sessionId: string, track: MediaStreamTrack, height: number): void {
    const pc = this.sfu?.getPeerConnections().sub ?? this.peers.get(sessionId)?.pc;
    const receiver = pc?.getReceivers().find(r => r.track === track);
    if (receiver) tuneScreenReceiver(receiver, height);
  }

  private meshTrack(sessionId: string, field: "camera_mid" | "screen_video_mid" | "microphone_mid" | "screen_audio_mid"): MediaStreamTrack | undefined {
    if (this.sfu) return;
    const pending = this.pendingStates.get(sessionId);
    if (pending?.channelId !== this.snapshot.channelId) return;
    const membership = this.snapshot.participants.find(participant => participant.sessionId === sessionId)?.membershipId;
    if (pending.state.membership_id && membership && pending.state.membership_id !== membership) return;
    const mid = pending.state[field];
    const track = mid ? this.peers.get(sessionId)?.remoteTracksByMid.get(mid) : undefined;
    const kind = field === "camera_mid" || field === "screen_video_mid" ? "video" : "audio";
    return track?.readyState === "live" && track.kind === kind ? track : undefined;
  }

  // Both sources have explicit IDs for current publishers. Older clients
  // announce screen audio only, so retain their single remaining voice track.
  getRemoteAudioTracks(sessionId: string): RemoteAudioTracks {
    const stream = this.getRemoteStream(sessionId);
    const participant = this.snapshot.participants.find((p) => p.sessionId === sessionId);
    const screenId = participant?.screenAudioTrackId ?? null;
    const audio = (stream?.getAudioTracks() ?? []).filter((t) => t.readyState !== "ended");
    // A resumed music publication can reuse the participant stream after a
    // muted receiver track. Always route the most recent music track.
    if (participant?.bot === "music") return { voice: audio.at(-1) ?? null, screen: null };
    const screen = screenId ? audio.find((t) => t.id === screenId) ?? this.meshTrack(sessionId, "screen_audio_mid") ?? null : null;
    const micId = participant?.microphoneTrackId;
    const micByMid = micId ? this.meshTrack(sessionId, "microphone_mid") : undefined;
    const voice = audio.find(t => t !== screen && (micId === undefined || t.id === micId || t === micByMid)) ?? null;
    return { voice, screen: participant?.watchingScreen === false ? null : screen };
  }

  setScreenSubscription(sessionId: string, watch: boolean): void {
    const target = this.snapshot.participants.find(p => p.sessionId === sessionId);
    if (!target?.screenSharing || sessionId === this.snapshot.selfSessionId ||
        this.leaving || this.screens.watches(sessionId) === watch) return;
    this.screens.set(sessionId, watch);
    this.update({ participants: this.snapshot.participants });
    if (!this.sfu) this.sendStateTo(sessionId);
  }

  setAllScreenSubscriptions(watch: boolean): void {
    if (this.leaving || !this.snapshot.channelId) return;
    this.screens.setAll(watch);
    this.update({ participants: this.snapshot.participants });
    if (!this.sfu) this.broadcastState();
  }

  constructor(
    private readonly http: HttpClient,
    private readonly realtime: RealtimeClient,
    private readonly notify?: (message: string) => void,
  ) {
    this.rosterAudio = new VoiceAudioPublisher(http);
    this.unsubscribe = realtime.subscribe((e) => {
      void this.onEvent(e);
    });
    this.unsubscribeConnection = realtime.onConnectionStateChange?.((state) => {
      if (state === "connected") {
        this.requestMembershipSync();
        if (!this.leaving && this.snapshot.state === "active") this.broadcastState();
      }
    });
  }

  dispose(): void {
    if (this.unsubscribe) {
      this.unsubscribe();
      this.unsubscribe = null;
    }
    this.unsubscribeConnection?.();
    this.unsubscribeConnection = null;
    void this.leave();
  }

  getSnapshot(): VoiceSnapshot {
    return this.snapshot;
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    listener(this.snapshot);
    return () => this.listeners.delete(listener);
  }

  join(channelId: string): Promise<void> {
    if (this.changing || this.leaving || this.snapshot.channelId === channelId) return Promise.resolve();
    return this.runChange(async () => {
      const previousChannel = this.snapshot.channelId;
      this.update(previousChannel
        ? { pendingChannelId: channelId, error: null }
        : { channelId, pendingChannelId: channelId, state: "joining", error: null });
      let joined: JoinResponse | undefined;
      try {
        await this.ensureIceServers();
        if (this.leaving) return;
        await this.acquireLocalStream();
        if (this.leaving) return;
        joined = await this.http.post<JoinResponse>(`/api/v1/channels/${channelId}/voice/join`, { leaseOwner: this.leaseOwner });
        this.membership = joined;
        if (previousChannel && !joined.self.membershipId) await this.leaveChannel(previousChannel);
        if (this.leaving) return;
        await this.attachMembership(joined);
      } catch (error) {
        if (this.leaving) return;
        if (joined) {
          if (await this.handleJoinFailure(joined, error)) return;
        } else if (previousChannel) {
          this.update({ pendingChannelId: null, error: voiceError(error) });
          this.requestMembershipSync();
        } else {
          this.clearMembership(voiceError(error));
        }
        if (!this.leaving) throw error;
      }
    });
  }

  leave(): Promise<void> {
    if (this.leaving) return this.leaving;
    if (!this.changing && !this.snapshot.channelId) return Promise.resolve();
    const channelId = this.snapshot.channelId;
    const changing = this.changing;
    const operation = Promise.resolve().then(async () => {
      await changing?.catch(() => undefined);
      if (this.membership?.self.membershipId) {
        const membership = this.membership;
        await this.releaseMembership(membership.self.membershipId!);
        if (membership.leaseOwner) {
          // A moderator may have moved this same client while it was leaving.
          const current = await this.getMembership().catch(() => null);
          if (current?.leaseOwner === membership.leaseOwner && current.self.membershipId) {
            await this.releaseMembership(current.self.membershipId);
          }
        }
      } else if (this.membership || !changing) {
        await this.leaveChannel(this.membership?.channelId ?? channelId);
      }
      this.clearMembership();
    });
    this.leaving = operation.finally(() => { this.leaving = null; });
    this.realtime.setVoiceLease?.(null);
    this.rosterAudio.clear();
    this.update({ state: "leaving", pendingChannelId: null });
    if (channelId) {
      for (const [sid, peer] of this.peers) {
        this.realtime.send("voice.hangup", {
          channel_id: channelId,
          call_id: peer.callId,
          target_session_id: sid,
          reason: "voice_leave"
        });
      }
    }
    this.closeTransport();
    this.cancelMediaConnect?.();
    this.tearDownLocal();
    return this.leaving;
  }

  async moveParticipant(fromChannelId: string, channelId: string, sessionId: string): Promise<void> {
    await this.http.post(`/api/v1/channels/${channelId}/voice/move`, { fromChannelId, sessionId });
  }

  private applyModeration(state: VoiceModerationState, channelId?: string | null): void {
    if (!this.snapshot.channelId ||
        (channelId ? channelId !== this.snapshot.channelId : this.membership?.workspaceId !== state.workspaceId)) return;
    const previous = this.snapshot.participants;
    const participants = previous.map(participant => participant.userId === state.userId
      ? withVoiceModeration(participant, state)
      : participant);
    if (!participants.some((participant, index) => participant !== previous[index])) return;
    this.update({ participants });
    const self = participants.find(participant => participant.sessionId === this.snapshot.selfSessionId);
    if (self?.userId === state.userId && !this.sfuUrl && (self.serverMuted || self.serverDeafened)) {
      this.closeTransport();
      this.notify?.(t(VOICE_MESH_RESTRICTED));
      this.requestMembershipSync();
    }
  }

  private runChange(change: () => Promise<void>): Promise<void> {
    const operation = Promise.resolve().then(change).finally(() => {
      this.changing = null;
      if (this.syncRequested) this.requestMembershipSync();
    });
    this.changing = operation;
    return operation;
  }

  private async getMembership(): Promise<JoinResponse | null> {
    const response = await this.http.get<{ item: JoinResponse | null }>("/api/v1/voice/session");
    return response.item;
  }

  private requestMembershipSync(): void {
    if (this.leaving || !this.membership?.self.membershipId) return;
    this.syncRequested = true;
    if (this.changing) return;
    this.syncRequested = false;
    void this.runChange(async () => {
      let current: JoinResponse | null;
      try {
        current = await this.getMembership();
      } catch {
        // A later reconnect or room event retries the roster.
        return;
      }
      if (this.leaving) return;
      if (!current) {
        this.clearMembership();
      } else if (this.membership?.leaseOwner && current.leaseOwner !== this.membership.leaseOwner) {
        // The same login may be open elsewhere. Only follow moves of this client.
        this.clearMembership();
      } else if (current.self.membershipId !== this.membership?.self.membershipId) {
        this.membership = current;
        try {
          await this.attachMembership(current);
        } catch (error) {
          if (!this.leaving) await this.handleJoinFailure(current, error);
        }
      } else {
        this.rosterAudio.reconcile(current, this.snapshot.muted, this.deafened);
        this.updateChannelSounds(current);
        void this.reloadVoiceRoster(current.channelId);
        if (typeof current.self.revision !== "number") return;
        this.applyModeration({
          workspaceId: current.workspaceId ?? "",
          userId: current.self.userId,
          serverMuted: !!current.self.serverMuted,
          serverDeafened: !!current.self.serverDeafened,
          revision: current.self.revision,
        }, current.channelId);
      }
    });
  }

  private async attachMembership(joined: JoinResponse): Promise<void> {
    const { channelId, self } = joined;
    const others = joined.others ?? [];
    if (this.snapshot.channelId !== channelId || this.snapshot.selfSessionId) {
      this.closeTransport();
      this.stopLocalVideo();
    }
    this.screens.setAll(getVoiceSettings().autoWatchScreens);
    for (const [session, pending] of this.pendingStates) {
      if (pending.channelId !== channelId) this.pendingStates.delete(session);
    }
    this.update({
      channelId, pendingChannelId: channelId, state: "joining", selfSessionId: self.sessionId,
      voiceJoinSound: joined.voiceJoinSound, voiceLeaveSound: joined.voiceLeaveSound,
      participants: [self, ...others.map(participant => this.withTrackState(channelId, participant))], cameraOn: false, screenSharing: false, error: null,
    });
    if (this.leaving) return;
    this.rosterAudio.reconcile(joined, this.snapshot.muted, this.deafened);
    // Closing a peer can leave a pending SDP operation unresolved. Release the
    // server membership as soon as the user cancels this media connection.
    const cancelled = new Promise<void>(resolve => { this.cancelMediaConnect = resolve; });
    try {
      await Promise.race([this.connectMembershipMedia(joined, this.mediaEpoch), cancelled]);
    } finally {
      this.cancelMediaConnect = undefined;
    }
    if (!this.leaving) {
      this.update({ state: "active", pendingChannelId: null });
      if (this.sfu) this.broadcastState();
      clearInterval(this.rosterTimer);
      void this.reloadVoiceRoster(channelId);
      this.rosterTimer = setInterval(() => void this.reloadVoiceRoster(channelId), 15000);
    }
  }

  private async connectMembershipMedia(joined: JoinResponse, epoch: number): Promise<void> {
    const { channelId, self, leaseOwner } = joined;
    if (this.sfuUrl) {
      await this.startSfu(channelId, self.membershipId);
      return;
    }
    this.realtime.setVoiceLease?.(leaseOwner && self.membershipId ? self.membershipId : null, leaseOwner);
    for (const other of joined.others ?? []) {
      if (epoch !== this.mediaEpoch) return;
      if (!this.peers.has(other.sessionId)) await this.dialPeer(other);
    }
  }

  private async handleJoinFailure(joined: JoinResponse, error: unknown): Promise<boolean> {
    const id = joined.self.membershipId;
    if (id) {
      const current = await this.getMembership().catch(() => null);
      if (this.leaving) return true;
      if (current && current.self.membershipId !== id) {
        this.requestMembershipSync();
        return true;
      }
      await this.releaseMembership(id);
    } else {
      await this.leaveChannel(joined.channelId);
    }
    if (!this.leaving) this.clearMembership(voiceError(error));
    return false;
  }

  private async leaveChannel(channelId: string | null): Promise<void> {
    if (channelId) await this.http.post(`/api/v1/channels/${channelId}/voice/leave`, {}).catch(() => undefined);
  }

  private async releaseMembership(membershipId: string): Promise<void> {
    await this.http.del(`/api/v1/voice/session?membershipId=${encodeURIComponent(membershipId)}`).catch(() => undefined);
  }

  private clearMembership(error: string | null = null): void {
    this.rosterAudio.clear();
    clearInterval(this.rosterTimer);
    this.rosterRead = undefined;
    this.realtime.setVoiceLease?.(null);
    this.closeTransport();
    this.tearDownLocal();
    this.membership = null;
    this.screens.setAll(false);
    this.pendingStates.clear();
    this.syncRequested = false;
    this.snapshot = { ...IDLE, muted: this.snapshot.muted, error };
    this.emit();
  }

  toggleMute(): boolean {
    return this.setMute(!this.snapshot.muted);
  }

  // Явный mute пользователя. idempotent. Реальное состояние трека —
  // комбинация mute и PTT-гейта (см. applyAudioEnabled).
  setMute(muted: boolean): boolean {
    if (this.snapshot.muted === muted) return muted;
    this.update({ muted });
    this.rosterAudio.set(muted, this.deafened);
    this.applyAudioEnabled();
    this.broadcastState();
    return muted;
  }

  isMuted(): boolean {
    return this.snapshot.muted;
  }

  // PTT-гейт. НЕ трогает snapshot.muted — микрофон визуально остаётся
  // «включённым». На keydown PTT → open=true, на keyup → open=false.
  setPttGate(open: boolean): void {
    if (this.pttGateOpen === open) return;
    this.pttGateOpen = open;
    this.applyAudioEnabled();
  }

  setDeafened(value: boolean, monitoringMic = false): void {
    this.share.setMicMonitoring(monitoringMic);
    if (this.deafened === value) return;
    this.deafened = value;
    this.rosterAudio.set(this.snapshot.muted, value);
    this.applyAudioEnabled();
    this.broadcastState();
  }

  // Микрофонный трек активен только если пользователь не замьютил И PTT-гейт
  // открыт. Системный звук (screenAudioTrack) не гейтим — он не должен
  // пропадать при mute/PTT микрофона.
  private applyAudioEnabled(): void {
    if (!this.localStream) return;
    const self = this.snapshot.participants.find(participant => participant.sessionId === this.snapshot.selfSessionId);
    const enabled = !this.snapshot.muted && !this.deafened && !self?.serverMuted && !self?.serverDeafened && this.pttGateOpen;
    for (const t of this.localStream.getAudioTracks()) {
      if (t === this.screenAudioTrack) continue;
      t.enabled = enabled;
    }
  }

  isActive(): boolean {
    return !!this.snapshot.channelId;
  }

  async toggleCamera(preview?: CameraPipeline): Promise<boolean> {
    if (this.snapshot.state !== "active" || this.pickingCamera) {
      preview?.dispose();
      return false;
    }
    if (this.cameraTrack) {
      preview?.dispose();
      this.stopCamera(this.cameraTrack);
      return false;
    }
    this.pickingCamera = true;
    const owner = this.mediaEpoch;
    try {
      let pipeline = preview;
      if (!pipeline) {
        const stream = await navigator.mediaDevices.getUserMedia({ video: buildVideoConstraints() });
        const raw = stream.getVideoTracks()[0];
        for (const extra of stream.getTracks()) if (extra !== raw) extra.stop();
        if (!raw) return false;
        pipeline = await wrapCameraTrack(raw);
      }
      const { track } = pipeline;
      if (owner !== this.mediaEpoch || this.snapshot.state !== "active" || !this.localStream || track.readyState === "ended") {
        pipeline.dispose();
        return false;
      }
      this.cameraPipeline = pipeline;
      this.cameraTrack = track;
      track.onended = () => this.stopCamera(track);
      this.localStream.addTrack(track);
      this.mediaAddTrack(track);
      this.update({ cameraOn: true, error: null });
      this.broadcastState();
      return true;
    } finally {
      this.pickingCamera = false;
    }
  }

  private stopCamera(track: MediaStreamTrack): void {
    if (this.cameraTrack !== track) return;
    this.cameraTrack = null;
    track.onended = null;
    this.localStream?.removeTrack(track);
    this.mediaRemoveTrack(track);
    this.cameraPipeline?.dispose();
    this.cameraPipeline = null;
    this.update({ cameraOn: false });
    this.broadcastState();
  }

  async toggleScreenShare(quality: ScreenShareQuality, options?: ScreenShareOptions): Promise<boolean> {
    const stream = this.localStream, epoch = this.mediaEpoch;
    if (this.snapshot.state !== "active" || !stream) return false;
    if (this.screenTrack) {
      this.stopScreenShare();
      return false;
    }
    const current = () => epoch === this.mediaEpoch && this.snapshot.state === "active" && this.localStream === stream;
    const started = await this.share.start({
      stream, current,
      publishers: () => {
        if (!this.sfu) return Array.from(this.peers.values(), peer => peer.pc);
        const { pub } = this.sfu.getPeerConnections();
        return pub ? [pub] : [];
      },
      publish: track => this.mediaAddTrack(track),
      unpublish: track => this.mediaRemoveTrack(track),
      ended: () => this.stopScreenShare(),
      audioLost: () => this.broadcastState(),
      notify: this.notify,
    }, quality, options);
    if (!started || !current() || !this.share.track) return false;
    this.update({ screenSharing: true, error: null });
    this.broadcastState();
    return true;
  }

  private stopScreenShare(): void {
    this.share.stop();
    this.update({ screenSharing: false });
    this.broadcastState();
  }

  // ---- media transport (mesh peers ↔ SFU pub-PC) ---------------------------
  // Камера/экран/screen-audio меняют набор ОТПРАВЛЯЕМЫХ треков. В mesh это
  // выполняется на каждом peer-PC, в SFU — на единственном pub-PC. Эти
  // helper'ы прячут разницу, чтобы toggleCamera/toggleScreenShare не
  // ветвились на каждом шаге. localStream.addTrack/removeTrack делается
  // вызывающим — он общий для обоих режимов.

  private mediaAddTrack(track: MediaStreamTrack): void {
    const stream = this.localStream;
    if (!stream) return;
    const encoding = track === this.screenTrack ? this.screenEncoding : undefined;
    if (this.sfu) {
      this.sfu.addTrack(track, stream, encoding);
      return;
    }
    for (const peer of this.peers.values()) {
      if (peer.wantsScreen === false && (track === this.screenTrack || track === this.screenAudioTrack)) continue;
      try {
        publishVoiceTrack(peer.pc, track, stream, encoding);
      } catch {
        /* ignore — peer закрывается */
      }
    }
  }

  private mediaRemoveTrack(track: MediaStreamTrack): void {
    if (this.sfu) {
      this.sfu.removeTrackByRef(track);
      return;
    }
    for (const peer of this.peers.values()) {
      try {
        stopVoiceTrack(peer.pc, track);
      } catch {
        /* ignore — peer закрывается */
      }
    }
  }

  // ---- internals -----------------------------------------------------------

  private async dialPeer(other: VoiceParticipant): Promise<void> {
    const callId = randomId();
    // Caller — impolite (polite=false). Он не уступает в коллизии.
    const peer = this.createPeer(other.sessionId, callId, /*polite*/ false);
    this.peers.set(other.sessionId, peer);
    // onnegotiationneeded на свежесозданном PC после synchronous addTrack
    // не всегда стреляет надёжно (зависит от браузера/таймингов) — особенно
    // при re-join, когда создаётся новый PC поверх свежеуничтоженного.
    // Явно триггерим initial offer через setLocalDescription() без аргумента
    // (в современных браузерах он сам собирает корректный offer/answer на
    // основе текущего state). Последующие renegotiate'ы (camera/screen
    // toggle) уже обрабатывает onnegotiationneeded.
    await this.offerPeer(other.sessionId, peer, false, other.userId);
  }

  private queuePeerNegotiation(sessionId: string, peer: PeerEntry, negotiate: () => Promise<void>): Promise<void> {
    peer.negotiationQueue = peer.negotiationQueue.then(async () => {
      if (this.peers.get(sessionId) === peer) await negotiate();
    }).catch(() => { /* The peer may have closed while negotiating. */ });
    return peer.negotiationQueue;
  }

  private offerPeer(sessionId: string, peer: PeerEntry, iceRestart = false, userId?: string): Promise<void> {
    const { pc } = peer;
    const current = () => this.peers.get(sessionId) === peer && (!iceRestart || peer.recovery.active);
    return this.queuePeerNegotiation(sessionId, peer, async () => {
      if (!current()) return;
      if (iceRestart && pc.signalingState === "have-local-offer") {
        await pc.setLocalDescription({ type: "rollback" });
        peer.negotiationId = undefined;
      }
      if (!current() || pc.signalingState !== "stable") return;
      if (iceRestart) {
        const offer = await pc.createOffer({ iceRestart: true });
        if (!current()) return;
        await pc.setLocalDescription(offer);
      } else {
        await pc.setLocalDescription();
      }
      const description = pc.localDescription;
      if (!description || this.peers.get(sessionId) !== peer) return;
      const negotiationId = randomId();
      peer.negotiationId = negotiationId;
      const sent = this.realtime.send("voice.offer", {
        call_id: peer.callId,
        target_session_id: sessionId,
        target_user_id: userId,
        channel_id: this.snapshot.channelId ?? "",
        sdp: { type: description.type, sdp: description.sdp, negotiationId }
      });
      if (sent === false && iceRestart && this.peers.get(sessionId) === peer) {
        await pc.setLocalDescription({ type: "rollback" });
        peer.negotiationId = undefined;
        return;
      }
      this.sendStateTo(sessionId);
    });
  }

  private createPeer(peerSessionId: string, callId: string, polite: boolean): PeerEntry {
    const pc = new RTCPeerConnection({ iceServers: this.iceServers ?? [] });
    const remoteStream = new MediaStream();

    const recovery = new PeerRecovery(
      () => { void this.offerPeer(peerSessionId, entry, true); },
      () => {},
      () => {
        this.destroyPeer(peerSessionId);
        this.emit();
      },
    );
    const entry: PeerEntry = {
      pc,
      wantsScreen: this.pendingStates.get(peerSessionId)?.state.watch_screen !== false,
      callId,
      remoteStream,
      remoteTracksByMid: new Map(),
      pendingCandidates: [],
      recovery,
      negotiationQueue: Promise.resolve(),
      polite
    };

    pc.ontrack = (evt) => {
      if (this.peers.get(peerSessionId) !== entry) return;
      const { track } = evt;
      const mid = evt.transceiver.mid;
      if (mid !== null) entry.remoteTracksByMid.set(mid, track);
      const previous = remoteStream.getTracks().find(item => item.id === track.id);
      if (previous && previous !== track) remoteStream.removeTrack(previous);
      if (previous !== track) remoteStream.addTrack(track);
      track.addEventListener("ended", () => {
        if (mid !== null && entry.remoteTracksByMid.get(mid) === track) entry.remoteTracksByMid.delete(mid);
        remoteStream.removeTrack(track);
        if (this.peers.get(peerSessionId) === entry) this.emit();
      }, { once: true });
      this.emit();
    };
    pc.onicecandidate = (evt) => {
      if (!evt.candidate || this.peers.get(peerSessionId) !== entry) return;
      this.realtime.send("voice.ice", {
        channel_id: this.snapshot.channelId ?? "",
        call_id: callId,
        target_session_id: peerSessionId,
        candidate: evt.candidate.toJSON()
      });
    };
    pc.onconnectionstatechange = () => {
      if (this.peers.get(peerSessionId) !== entry) return;
      recovery.connectionChanged(pc.connectionState);
    };
    // Perfect-negotiation: каждое изменение треков (addTrack/removeTrack
    // на нашей стороне) триггерит negotiationneeded — мы создаём offer
    // и шлём. handleOffer на той стороне умеет принимать пере-offer.
    pc.onnegotiationneeded = () => this.offerPeer(peerSessionId, entry);

    if (this.localStream) {
      for (const t of this.localStream.getTracks()) {
        if (!entry.wantsScreen && (t === this.screenTrack || t === this.screenAudioTrack)) continue;
        publishVoiceTrack(pc, t, this.localStream, t === this.screenTrack ? this.screenEncoding : undefined);
      }
    }
    return entry;
  }

  private destroyPeer(sessionId: string): void {
    const peer = this.peers.get(sessionId);
    if (!peer) return;
    this.peers.delete(sessionId);
    peer.recovery.cancel();
    peer.pc.onconnectionstatechange = null;
    peer.pc.onicecandidate = null;
    peer.pc.onnegotiationneeded = null;
    peer.pc.ontrack = null;
    try {
      peer.pc.close();
    } catch {
      /* ignore */
    }
  }

  private closeTransport(): void {
    this.mediaEpoch++;
    const sfu = this.sfu;
    this.sfu = null;
    sfu?.stop();
    for (const sid of this.peers.keys()) this.destroyPeer(sid);
  }

  private stopLocalVideo(): void {
    this.share.stop(false);
    if (this.cameraTrack) {
      this.localStream?.removeTrack(this.cameraTrack);
      this.cameraTrack.stop();
    }
    this.cameraPipeline?.dispose();
    this.cameraPipeline = null;
    this.cameraTrack = null;
  }

  private tearDownLocal(): void {
    this.stopLocalVideo();
    // N.4: dispose до stop'а localStream — он гасит raw mic-треки и
    // AudioContext (иначе после выхода остаётся висеть mic-индикатор:
    // localStream.getTracks() для cirvo-режимов содержит только
    // обработанный track, а не сырой).
    if (this.micPipeline) {
      this.micPipeline.dispose();
      this.micPipeline = null;
    }
    if (this.localStream) {
      for (const t of this.localStream.getTracks()) t.stop();
      this.localStream = null;
    }
  }

  private async ensureIceServers(): Promise<void> {
    if (this.iceServers) return;
    let r: IceServersResponse;
    try {
      r = await this.http.get<IceServersResponse>("/api/v1/media/config");
    } catch {
      // Поля не трогаем: неудачный ответ не кэшируется, следующий вход в
      // канал запросит конфигурацию заново.
      throw new Error(t(MEDIA_CONFIG_UNAVAILABLE));
    }
    this.iceServers = r.iceServers ?? [];
    this.sfuUrl = r.sfuUrl?.trim() ? r.sfuUrl.trim() : null;
  }

  // SFU обязателен, когда сервер его анонсировал. Initial connect должен
  // завершиться до перехода voice state в active; дальнейшие обрывы
  // восстанавливаются внутри SfuSession.
  private async startSfu(channelId: string, membershipId?: string): Promise<void> {
    if (!this.sfuUrl || !this.localStream) throw new Error("sfu configuration unavailable");
    const session = new SfuSession({
      wsUrl: this.sfuUrl,
      serverUrl: this.http.baseUrl,
      getAccessToken: () => this.http.getTokens()?.accessToken ?? null,
      getTicket: async () => {
        const expected = membershipId ? `?membershipId=${encodeURIComponent(membershipId)}` : "";
        const result = await this.http.post<{ ticket: string }>(
          `/api/v1/channels/${channelId}/voice/sfu-ticket${expected}`,
          {}
        );
        return result.ticket || null;
      },
      channelId,
      iceServers: this.iceServers ?? [],
      getPublishedSlots: () => this.publishedSlots(),
      getScreenSelection: () => this.screens.selection(this.snapshot.participants),
      getScreenEncoding: (track) => track === this.screenTrack ? this.screenEncoding : undefined,
      refreshIceServers: async () => {
        const config = await this.http.get<IceServersResponse>("/api/v1/media/config");
        this.iceServers = config.iceServers ?? [];
        return this.iceServers;
      },
      onRemoteChange: (sessionId) => {
        if (this.sfu !== session || this.snapshot.channelId !== channelId) return;
        if (sessionId && !this.snapshot.participants.some(p => p.sessionId === sessionId)) {
          void this.reloadVoiceRoster(channelId);
        }
        this.update({ participants: this.snapshot.participants.map(participant => this.withTrackState(channelId, participant)) });
      },
      onStateChange: (state) => {
        if (this.sfu !== session || this.snapshot.channelId !== channelId) return;
        if (state === "reconnecting") {
          this.update({ state: "media-reconnecting", error: null });
          this.requestMembershipSync();
          return;
        }
        if (this.snapshot.state === "media-reconnecting") {
          this.update({ state: "active", error: null });
          this.broadcastState();
          void this.reloadVoiceRoster(channelId);
        }
      }
    });
    this.sfu = session;
    await session.start(this.localStream);
  }

  private async reloadVoiceRoster(channelId: string): Promise<void> {
    const expected = this.membership;
    if (!expected || this.leaving) return;
    if (this.rosterRead === expected) return this.rosterResult;
    const revision = this.rosterRevision;
    this.rosterRead = expected;
    this.rosterResult = this.readVoiceRoster(channelId, expected, revision);
    return this.rosterResult;
  }

  private async readVoiceRoster(channelId: string, expected: JoinResponse, revision: number): Promise<void> {
    try {
      const data = await this.http.get<{ items: VoiceParticipant[] }>(
        `/api/v1/channels/${channelId}/voice/participants`
      );
      if (this.snapshot.channelId !== channelId || this.membership !== expected || this.leaving ||
          revision !== this.rosterRevision || !Array.isArray(data.items)) return;
      const bySession = new Map(this.snapshot.participants.map(p => [p.sessionId, p]));
      const roster = data.items.filter(p => p.sessionId !== expected.self.sessionId);
      for (const p of roster) {
        if (this.sfu && !bySession.has(p.sessionId)) this.sendStateTo(p.sessionId);
      }
      const self = bySession.get(expected.self.sessionId) ?? expected.self;
    const participants = this.screens.reconcile(this.snapshot.participants,
      [self, ...roster.map(p => this.withTrackState(channelId, p))], self.sessionId);
      const present = new Set(participants.map(participant => participant.sessionId));
      for (const sessionId of this.peers.keys()) {
        if (!present.has(sessionId)) this.destroyPeer(sessionId);
      }
      if (JSON.stringify(this.snapshot.participants) !== JSON.stringify(participants)) this.update({ participants });
    } catch {
      // The next voice event or reconnect will retry convergence.
    } finally {
      if (this.rosterRead === expected) this.rosterRead = undefined;
    }
  }

  private async acquireLocalStream(): Promise<void> {
    if (this.localStream) return;
    // I.2: constraints из voiceSettings. По умолчанию ec/agc/ns включены
    // (нативный WebRTC-стек Chromium — NS3/AEC3/AGC2, бесплатно). Юзер
    // может выключить флаги в Settings → Голос и видео → Расширенные.
    const raw = await navigator.mediaDevices.getUserMedia({
      audio: buildAudioConstraints(),
      video: false
    });
    this.micPipeline = await wrapMicStream(raw, this.notify);
    this.localStream = this.micPipeline.stream;
    this.applyAudioEnabled();
  }

  private updateChannelSounds(settings: ChannelSoundSettings): void {
    const { voiceJoinSound, voiceLeaveSound } = settings;
    if (voiceJoinSound !== this.snapshot.voiceJoinSound || voiceLeaveSound !== this.snapshot.voiceLeaveSound) {
      this.update({ voiceJoinSound, voiceLeaveSound });
    }
  }

  private async onEvent(event: RealtimeEvent): Promise<void> {
    if (event.event === "channel.updated") {
      const channel = event.payload as ({ id: string } & ChannelSoundSettings) | undefined;
      if (channel?.id && channel.id === this.snapshot.channelId) this.updateChannelSounds(channel);
      return;
    }
    if (event.event === "voice.moderation_updated") {
      const state = readVoiceModeration(event.payload);
      if (state) this.applyModeration(state, event.channelId);
      return;
    }
    if (event.event === "voice.session_changed") {
      const payload = event.payload as { sessionId?: string } | undefined;
      if (payload?.sessionId === this.membership?.self.sessionId) this.requestMembershipSync();
      return;
    }
    if (event.event === "voice.joined") {
      this.handleVoiceJoined(event.payload as VoiceEventPayload | undefined);
      return;
    }
    if (event.event === "voice.left") {
      this.handleVoiceLeft(event.payload as VoiceEventPayload | undefined);
      return;
    }
    if (!event.event.startsWith("voice.")) return;
    if (this.snapshot.state !== "active" && this.snapshot.state !== "joining" &&
        this.snapshot.state !== "media-reconnecting") return;
    const p = event.payload as RelayPayload | undefined;
    if (!p || !p.call_id || !p.from_session_id) return;
    if (event.event === "voice.state") {
      this.handleState(p);
      return;
    }
    if (p.channel_id !== this.snapshot.channelId) return;
    // Принимаем только трафик от участников этого же voice-канала.
    const known = () => this.snapshot.participants.some(x => x.sessionId === p.from_session_id);
    if (!known()) {
      if (event.event !== "voice.offer" && event.event !== "voice.ice") return;
      const membership = this.membership;
      await this.reloadVoiceRoster(p.channel_id);
      if (this.leaving || this.membership !== membership || this.snapshot.channelId !== p.channel_id || !known()) return;
    }

    switch (event.event) {
      case "voice.offer":
        await this.handleOffer(p);
        break;
      case "voice.answer":
        await this.handleAnswer(p);
        break;
      case "voice.ice":
        await this.handleIce(p);
        break;
      case "voice.hangup":
        if (this.peers.get(p.from_session_id)?.callId === p.call_id) this.destroyPeer(p.from_session_id);
        break;
    }
  }

  async applyScreenShareQuality(quality: ScreenShareQuality, options?: ScreenShareOptions): Promise<void> {
    const next = await this.share.change(quality, options);
    if (!next || this.screenTrack !== next.track) return;
    const { track, mode } = next;
    if (this.sfu) {
      await this.sfu.applyVideoEncoding(track, quality, mode);
      return;
    }
    // Параметры sender'ов в mesh независимы, ждём их параллельно: ошибка
    // одного (peer закрылся, поле не поддержано) не должна задерживать остальных.
    await Promise.all(
      [...this.peers.values()].map(async (peer) => {
        const sender = peer.pc.getSenders().find((s) => s.track === track);
        if (sender) await applySenderTuning(sender, quality, mode);
      })
    );
  }

  // Статистика видео для диагностики плавности (настройки → голос).
  // Собирает исходящий поток демонстрации и входящие видеопотоки.
  private readonly videoStats = new VideoStatsCollector();

  collectConnectionStats(): Promise<ConnectionStats> {
    if (this.sfu) {
      const { pub, sub } = this.sfu.getPeerConnections();
      return collectVoiceLinks([pub, sub], true);
    }
    return collectVoiceLinks(Array.from(this.peers.values(), peer => peer.pc), false);
  }

  async collectVideoStats(): Promise<VideoStatsSnapshot> {
    const streams: Array<{ pc: RTCPeerConnection; track: MediaStreamTrack }> = [];
    const addRemote = (pc: RTCPeerConnection, sessionId: string): void => {
      const track = this.getRemoteVideoStream(sessionId, "screen")?.getVideoTracks()[0];
      if (track) streams.push({ pc, track });
    };
    if (this.sfu) {
      const { pub, sub } = this.sfu.getPeerConnections();
      if (pub && this.screenTrack) streams.push({ pc: pub, track: this.screenTrack });
      if (sub) for (const participant of this.snapshot.participants) addRemote(sub, participant.sessionId);
    } else {
      for (const [sessionId, { pc }] of this.peers) {
        if (this.screenTrack) streams.push({ pc, track: this.screenTrack });
        addRemote(pc, sessionId);
      }
    }
    return this.videoStats.collect(streams, this.share.recentFps());
  }

  private handleState(p: RelayPayload): void {
    const { channel_id: channelId, from_session_id: sessionId, state } = p;
    if (!channelId || !sessionId || !state ||
        (channelId !== this.snapshot.channelId && channelId !== this.snapshot.pendingChannelId)) return;
    const current = this.snapshot.participants.find(participant => participant.sessionId === sessionId);
    if (channelId === this.snapshot.channelId && state.membership_id && current?.membershipId &&
        state.membership_id !== current.membershipId) return;
    const peer = this.peers.get(sessionId);
    if (peer && channelId === this.snapshot.channelId && peer.callId !== p.call_id) return;
    this.pendingStates.set(sessionId, { channelId, state });
    if (!current || channelId !== this.snapshot.channelId) return;
    if (peer && typeof state.watch_screen === "boolean") this.syncMeshScreen(peer, state.watch_screen);
    this.update({ participants: this.snapshot.participants.map(participant => participant === current
      ? this.withTrackState(channelId, participant) : participant) });
  }

  private syncMeshScreen(peer: PeerEntry, watch: boolean): void {
    const stream = this.localStream;
    if (peer.wantsScreen === watch || !stream) return;
    peer.wantsScreen = watch;
    // Drop only the senders for this viewer, never the source, microphone
    // or camera. Negotiation uses the same queue as starting a new share.
    for (const track of [this.screenTrack, this.screenAudioTrack]) {
      if (!track || track.readyState === "ended") continue;
      const sending = peer.pc.getSenders().some(s => s.track === track);
      if (watch && !sending) publishVoiceTrack(peer.pc, track, stream, track === this.screenTrack ? this.screenEncoding : undefined);
      else if (!watch && sending) stopVoiceTrack(peer.pc, track);
    }
  }

  private withTrackState(channelId: string, participant: VoiceParticipant): VoiceParticipant {
    const pending = this.pendingStates.get(participant.sessionId);
    const state = pending?.channelId === channelId &&
      (!pending.state.membership_id || !participant.membershipId || pending.state.membership_id === participant.membershipId)
      ? pending.state : undefined;
    const audio = state ? { selfMuted: state.self_muted === true, selfDeafened: state.self_deafened === true } : {};
    const forwarded = this.sfu?.getRemoteSlots(participant.sessionId);
    if (forwarded && (!participant.membershipId || forwarded.membershipId === participant.membershipId)) {
      const { camera, screen, screenAudio, microphone } = forwarded.slots;
      return { ...participant, ...audio, cameraOn: Boolean(camera), screenSharing: Boolean(screen),
        cameraTrackId: camera, screenVideoTrackId: screen, screenAudioTrackId: screenAudio, microphoneTrackId: microphone };
    }
    if (!state) return participant;
    return { ...participant, ...audio, screenSharing: !!state.screen_sharing, cameraOn: !!state.camera_on,
      cameraTrackId: state.camera_track_id, screenVideoTrackId: state.screen_video_track_id,
      screenAudioTrackId: state.screen_audio_track_id ?? null, microphoneTrackId: state.microphone_track_id };
  }

  private publishedSlots(): VoiceTrackSlots {
    return {
      microphone: this.localStream?.getAudioTracks().find(track => track !== this.screenAudioTrack)?.id ?? null,
      camera: this.cameraTrack?.id ?? null,
      screen: this.screenTrack?.id ?? null,
      screenAudio: this.screenAudioTrack?.id ?? null,
    };
  }

  private sendStateTo(sessionId: string): void {
    const slots = this.publishedSlots();
    const pc = this.peers.get(sessionId)?.pc;
    const mid = (id: string | null) => id ? pc?.getTransceivers?.().find(t => t.sender.track?.id === id)?.mid ?? undefined : undefined;
    try {
      this.realtime.send("voice.state", {
        channel_id: this.snapshot.channelId ?? "",
        call_id: this.peers.get(sessionId)?.callId ?? "state",
        target_session_id: sessionId,
        state: {
          ...(!this.sfu && { watch_screen: this.screens.watches(sessionId) }),
          self_muted: this.snapshot.muted,
          self_deafened: this.deafened,
          screen_sharing: !!slots.screen,
          camera_on: !!slots.camera,
          camera_track_id: slots.camera,
          screen_video_track_id: slots.screen,
          membership_id: this.membership?.self.membershipId,
          screen_audio_track_id: slots.screenAudio,
          microphone_track_id: slots.microphone,
          camera_mid: mid(slots.camera),
          screen_video_mid: mid(slots.screen),
          screen_audio_mid: mid(slots.screenAudio),
          microphone_mid: mid(slots.microphone),
        }
      });
    } catch {
      /* ignore */
    }
  }

  private broadcastState(): void {
    if (this.sfu) {
      // SFU: peers пуст, шлём всем участникам канала кроме себя.
      for (const p of this.snapshot.participants) {
        if (p.sessionId !== this.snapshot.selfSessionId) this.sendStateTo(p.sessionId);
      }
      return;
    }
    for (const sid of this.peers.keys()) {
      this.sendStateTo(sid);
    }
  }

  private handleVoiceJoined(p: VoiceEventPayload | undefined): void {
    if (!p || p.channelId !== this.snapshot.channelId) return;
    this.rosterRevision++;
    if (p.sessionId === this.snapshot.selfSessionId) return;
    const existing = this.snapshot.participants.find((x) => x.sessionId === p.sessionId);
    if (p.membershipId && p.membershipId === existing?.membershipId) return;
    if (p.joinedAt && existing?.joinedAt && Date.parse(p.joinedAt) < Date.parse(existing.joinedAt)) return;
    // Если этот session_id уже числится участником — это re-join
    // (например, юзер leave/join подряд, или мы пропустили voice.left
    // из-за race в шине). Уничтожаем устаревший peer и пересоздаём
    // запись — иначе новый offer от него прилетит и `known`-фильтр
    // ниже его пустит, но handleOffer попадёт в наш СТАРЫЙ peer
    // (signalingState!=stable, polite=false → ignoreOffer), и audio
    // не пойдёт.
    if (this.peers.has(p.sessionId)) {
      this.destroyPeer(p.sessionId);
    }
    const next: VoiceParticipant = {
      userId: p.userId,
      sessionId: p.sessionId,
      membershipId: p.membershipId,
      bot: p.bot,
      username: p.username ?? "",
      displayName: p.displayName,
      serverMuted: p.serverMuted,
      serverDeafened: p.serverDeafened,
      revision: p.revision,
      joinedAt: p.joinedAt ?? new Date().toISOString()
    };
    const without = this.snapshot.participants.filter((x) => x.sessionId !== p.sessionId);
    this.update({ participants: [...without, this.withTrackState(p.channelId, next)] });
    // Mesh: новый участник сам сделает offer нам — больше ничего. SFU:
    // обмена offer'ами между клиентами нет, поэтому шлём новичку своё
    // текущее screen/camera-состояние явно (иначе он не узнает, что мы
    // уже шарим экран).
    if (this.sfu) {
      this.sendStateTo(p.sessionId);
    }
  }

  private handleVoiceLeft(p: VoiceEventPayload | undefined): void {
    if (!p || p.channelId !== this.snapshot.channelId) return;
    this.rosterRevision++;
    const participant = this.snapshot.participants.find((x) => x.sessionId === p.sessionId);
    if (p.membershipId && participant?.membershipId && p.membershipId !== participant.membershipId) return;
    if (p.sessionId === this.snapshot.selfSessionId) {
      this.requestMembershipSync();
      return;
    }
    this.pendingStates.delete(p.sessionId);
    this.destroyPeer(p.sessionId);
    // F.2: в SFU-режиме peers пуст — remote-стрим ушедшего убираем у
    // сессии по авторитетному roster-событию.
    this.sfu?.dropRemote(p.sessionId);
    this.update({
      participants: this.snapshot.participants.filter((x) => x.sessionId !== p.sessionId)
    });
  }

  private async handleOffer(p: RelayPayload): Promise<void> {
    if (!p.sdp || !p.from_session_id) return;
    const { from_session_id: sessionId, sdp } = p;
    let existing = this.peers.get(sessionId);
    if (existing && existing.callId !== p.call_id) {
      // Simultaneous joins may start two offers with different call IDs.
      // Keep the offer from the lower session ID until either peer is established.
      const selfSessionId = this.snapshot.selfSessionId;
      if (existing.pc.remoteDescription || !selfSessionId || selfSessionId < sessionId) return;
      this.destroyPeer(sessionId);
      existing = undefined;
    }
    const peer = existing ?? this.createPeer(sessionId, p.call_id, /*polite*/ true);
    if (!existing) this.peers.set(sessionId, peer);
    await this.queuePeerNegotiation(sessionId, peer, async () => {
      // The polite peer lets Chromium roll back a colliding local offer.
      if (!peer.polite && peer.pc.signalingState !== "stable") return;
      await peer.pc.setRemoteDescription(sdp);
      peer.negotiationId = undefined;
      await this.drainPending(peer);
      await peer.pc.setLocalDescription();
      const description = peer.pc.localDescription;
      if (!description || this.peers.get(sessionId) !== peer) return;
      this.realtime.send("voice.answer", {
        channel_id: this.snapshot.channelId ?? "",
        call_id: p.call_id,
        target_session_id: sessionId,
        sdp: { type: description.type, sdp: description.sdp, negotiationId: sdp.negotiationId }
      });
      this.sendStateTo(sessionId);
    });
  }

  private async handleAnswer(p: RelayPayload): Promise<void> {
    if (!p.sdp || !p.from_session_id) return;
    const { from_session_id: sessionId, sdp } = p;
    const peer = this.peers.get(sessionId);
    if (!peer || peer.callId !== p.call_id) return;
    await this.queuePeerNegotiation(sessionId, peer, async () => {
      if (peer.pc.signalingState !== "have-local-offer") return;
      if (sdp.negotiationId && sdp.negotiationId !== peer.negotiationId) return;
      await peer.pc.setRemoteDescription(sdp);
      peer.negotiationId = undefined;
      await this.drainPending(peer);
    });
  }

  private async handleIce(p: RelayPayload): Promise<void> {
    if (!p.candidate || !p.from_session_id) return;
    const { from_session_id: sessionId, candidate } = p;
    const peer = this.peers.get(sessionId);
    if (!peer || peer.callId !== p.call_id) return;
    // Apply trickled candidates after the SDP for their ICE generation.
    await this.queuePeerNegotiation(sessionId, peer, async () => {
      if (!peer.pc.remoteDescription) {
        peer.pendingCandidates.push(candidate);
        return;
      }
      await peer.pc.addIceCandidate(candidate);
    });
  }

  private async drainPending(peer: PeerEntry): Promise<void> {
    const pending = peer.pendingCandidates;
    peer.pendingCandidates = [];
    for (const c of pending) {
      try {
        await peer.pc.addIceCandidate(c);
      } catch {
        /* ignore */
      }
    }
  }

  private update(patch: Partial<VoiceSnapshot>): void {
    const next = { ...this.snapshot, ...patch };
    if (patch.participants) {
      next.participants = this.screens.reconcile(this.snapshot.participants, patch.participants, next.selfSessionId);
    }
    this.snapshot = next;
    if (patch.participants) {
      this.applyAudioEnabled();
      this.sfu?.syncScreenSelection?.();
    }
    this.emit();
  }

  private emit(): void {
    for (const l of this.listeners) l(this.snapshot);
  }
}

function randomId(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
    return crypto.randomUUID();
  }
  return `vc-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function voiceError(error: unknown): string {
  if ((error as { code?: string } | null)?.code === "voice_mesh_restricted") return t(VOICE_MESH_RESTRICTED);
  return error instanceof Error ? error.message : "join failed";
}
