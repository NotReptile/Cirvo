import { t } from "../app/i18n";
import {
  acquireScreenShareStream, isScreenShareCancelled, releaseScreenShare,
  updateScreenCaptureQuality, watchScreenAudio,
} from "./screenSharePicker";
import { applyContentHint, resolveCodec, resolveMode, type ScreenShareOptions, type ScreenShareQualityLike } from "./screenShareTuning";
import type { ScreenEncoding } from "./voiceTracks";
import { getScreenShareOptions } from "./voiceSettings";
import { VideoStatsCollector, type OutboundVideoStats } from "./videoStats";

interface ShareTransport {
  stream: MediaStream;
  current(): boolean;
  publishers(): RTCPeerConnection[];
  publish(track: MediaStreamTrack, encoding?: ScreenEncoding): void;
  unpublish(track: MediaStreamTrack): void;
  ended(): void;
  audioLost(): void;
  notify?: (message: string) => void;
}

// Захват и жизненный цикл одинаковы для личного звонка, mesh и SFU.
// Транспорт отвечает за публикацию треков и согласование соединения.
export class ScreenShareSession {
  private picking = false;
  private active?: ShareTransport;
  private video: MediaStreamTrack | null = null;
  private audio: MediaStreamTrack | null = null;
  private monitoringMic = false;
  private restoreAudio = false;
  private settings?: ScreenEncoding;
  private sampleTimer?: ReturnType<typeof setInterval>;
  private history: { time: number; out: OutboundVideoStats }[] = [];

  // Keep the last 30 seconds available after switching back from a game.
  // No frames, audio, addresses or participant identifiers are recorded.
  private sampleSender(transport: ShareTransport, track: MediaStreamTrack): void {
    const collector = new VideoStatsCollector();
    let busy = false;
    this.sampleTimer = setInterval(async () => {
      if (busy || this.video !== track) return;
      busy = true;
      const settings = this.settings;
      try {
        const peers = transport.publishers();
        const { out } = await collector.collect(peers.map(pc => ({ pc, track })));
        if (out && this.video === track && this.settings === settings) {
          this.history.push({ time: performance.now(), out });
          if (this.history.length > 30) this.history.shift();
        }
      } catch {
        // A transport can close during reconnection.
      } finally { busy = false; }
    }, 1000);
  }

  recentFps() {
    const cutoff = performance.now() - 30000;
    return this.history.filter(row => row.time >= cutoff).map(row => row.out);
  }

  get track() { return this.video; }
  get audioTrack() { return this.audio; }
  get encoding() { return this.settings; }

  // Loopback can capture local mic playback. Keep ordinary deafen independent.
  setMicMonitoring(active: boolean): void {
    if (active === this.monitoringMic) return;
    this.monitoringMic = active;
    if (!this.audio) return;
    if (active) this.restoreAudio = this.audio.enabled;
    this.audio.enabled = !active && this.restoreAudio;
  }

  async start(transport: ShareTransport, quality: ScreenShareQualityLike, options = getScreenShareOptions()): Promise<boolean> {
    if (this.picking || this.video) return false;
    this.picking = true;
    try {
      const { stream, audioNotice } = await acquireScreenShareStream(quality, options);
      const track = stream.getVideoTracks()[0];
      const audio = stream.getAudioTracks()[0] ?? null;
      if (!track || track.readyState === "ended" || !transport.current()) {
        releaseScreenShare(track ?? null, audio);
        for (const extra of stream.getTracks()) extra.stop();
        return false;
      }
      for (const extra of stream.getTracks()) if (extra !== track && extra !== audio) extra.stop();
      this.active = transport;
      this.video = track;
      this.audio = audio;
      this.settings = { quality, mode: resolveMode(options.mode, quality), codec: resolveCodec(options.codec, quality) };
      applyContentHint(track, this.settings.mode);
      track.onended = () => { if (this.video === track) transport.ended(); };
      transport.stream.addTrack(track);
      transport.publish(track, this.settings);
      if (audio) {
        if (this.monitoringMic) {
          this.restoreAudio = audio.enabled;
          audio.enabled = false;
        }
        transport.stream.addTrack(audio);
        transport.publish(audio);
        watchScreenAudio(audio, (notice) => {
          if (this.audio !== audio) return;
          this.audio = null;
          transport.stream.removeTrack(audio);
          transport.unpublish(audio);
          transport.audioLost();
          transport.notify?.(notice);
        });
      }
      if (audioNotice) transport.notify?.(audioNotice);
      this.sampleSender(transport, track);
      return true;
    } catch (error) {
      this.stop();
      if (isScreenShareCancelled(error) || !transport.current()) return false;
      throw new Error(t("share.startFailed"));
    } finally {
      this.picking = false;
    }
  }

  async change(quality: ScreenShareQualityLike, options: ScreenShareOptions = getScreenShareOptions()) {
    const track = this.video;
    if (!track || !this.settings) return;
    // Кодек меняется при следующем запуске. Режим и частота обновляются на лету.
    const mode = resolveMode(options.mode, quality);
    const encoding = { quality, mode, codec: this.settings.codec };
    this.settings = encoding;
    this.history = [];
    applyContentHint(track, mode);
    try { await updateScreenCaptureQuality(track, quality); }
    catch { /* Sender still enforces the preset when capture constraints are unavailable. */ }
    if (this.settings === encoding && this.video === track) return { track, mode };
  }

  stop(detach = true): void {
    const transport = this.active;
    const video = this.video, audio = this.audio;
    if (!transport || !video) return;
    this.active = undefined;
    clearInterval(this.sampleTimer);
    this.sampleTimer = undefined;
    this.history = [];
    this.video = this.audio = null;
    this.settings = undefined;
    video.onended = null;
    for (const track of [video, audio]) {
      if (!track) continue;
      transport.stream.removeTrack(track);
      if (detach) {
        try { transport.unpublish(track); } catch { /* Transport already closed. */ }
      }
    }
    releaseScreenShare(video, audio);
    video.stop();
    audio?.stop();
  }
}
