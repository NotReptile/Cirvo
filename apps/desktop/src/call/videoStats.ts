import { t } from "../app/i18n";
// Диагностика плавности демонстрации экрана: разбор RTCStatsReport в
// короткие числа (FPS, битрейт, потери, RTT, буфер джиттера, причина
// ограничения качества). Разбор вынесен в чистые функции, чтобы их можно
// было проверить без браузера; VideoStatsCollector хранит предыдущие
// значения счётчиков, чтобы считать скорость по разности.

export interface OutboundVideoStats {
  sourceFps?: number | null;
  fps: number | null;
  width: number | null;
  height: number | null;
  bitrateKbps: number | null;
  // Оценка пропускной способности канала от браузера (по TWCC/REMB).
  // Если она ниже maxBitrate пресета, упираемся в сеть, а не в настройки.
  availableKbps: number | null;
  encodeMs: number | null;
  codec: string | null;
  encoder: string | null;
  limitationReason: string | null;
  nackCount: number | null;
  pliCount: number | null;
}

export interface InboundVideoStats {
  fps: number | null;
  width: number | null;
  height: number | null;
  bitrateKbps: number | null;
  lossPct: number | null;
  jitterMs: number | null;
  // Средняя задержка в буфере джиттера на кадр.
  jitterBufferMs: number | null;
  decodeMs: number | null;
  framesDropped: number | null;
  freezeCount: number | null;
  codec: string | null;
  decoder: string | null;
}

export interface VideoStatsSnapshot {
  recent?: OutboundVideoStats[];
  out: OutboundVideoStats | null;
  inbound: InboundVideoStats[];
  rttMs: number | null;
  hints: string[];
}

type Stat = Record<string, unknown> & { id: string; type: string; timestamp: number };
type ReportLike = { forEach(cb: (value: unknown) => void): void };

interface Prev {
  ts: number;
  bytes?: number;
  frames?: number;
  codecTime?: number;
  jbDelay?: number;
  jbCount?: number;
  lost?: number;
  received?: number;
}

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const str = (v: unknown): string | null => (typeof v === "string" && v ? v : null);
const round = (v: number | null, digits = 0): number | null => {
  if (v === null) return null;
  const k = 10 ** digits;
  return Math.round(v * k) / k;
};

function ratePerSec(cur: number | null, prev: number | undefined, dtMs: number): number | null {
  if (cur === null || prev === undefined || dtMs <= 0) return null;
  const d = cur - prev;
  return d < 0 ? null : (d * 1000) / dtMs;
}

export function summarizeReport(
  report: ReportLike,
  prevStore: Map<string, Prev>,
): VideoStatsSnapshot {
  const stats = new Map<string, Stat>();
  report.forEach((v) => {
    const s = v as Stat;
    if (s && typeof s.id === "string") stats.set(s.id, s);
  });

  let out: OutboundVideoStats | null = null;
  const inbound: InboundVideoStats[] = [];
  let rttMs: number | null = null;
  const nominated = [...stats.values()].filter(s => s.type === "candidate-pair" && s.nominated === true);

  for (const s of stats.values()) {
    const kind = str(s.kind) ?? str(s.mediaType);
    if (kind !== "video" || (s.type !== "outbound-rtp" && s.type !== "inbound-rtp")) continue;
    const transport = stats.get(str(s.transportId) ?? "");
    const pair = transport?.selectedCandidatePairId
      ? stats.get(String(transport.selectedCandidatePairId))
      : nominated.length === 1 ? nominated[0] : undefined;
    const rtt = num(pair?.currentRoundTripTime);
    if (rtt !== null) rttMs = Math.max(rttMs ?? 0, rtt * 1000);
    const prev = prevStore.get(s.id);
    const dt = prev ? s.timestamp - prev.ts : 0;
    const codecStat = str(s.codecId) ? stats.get(s.codecId as string) : undefined;
    const codec = codecStat ? str(codecStat.mimeType)?.replace("video/", "") ?? null : null;

    if (s.type === "outbound-rtp") {
      const bytes = num(s.bytesSent);
      const frames = num(s.framesEncoded);
      const encTime = num(s.totalEncodeTime);
      const dFrames = frames !== null && prev?.frames !== undefined ? frames - prev.frames : null;
      const dEnc = encTime !== null && prev?.codecTime !== undefined ? encTime - prev.codecTime : null;
      const bitrate = ratePerSec(bytes, prev?.bytes, dt);
      const reason = str(s.qualityLimitationReason);
      const available = num(pair?.availableOutgoingBitrate);
      const source = stats.get(str(s.mediaSourceId) ?? "");
      out = {
        sourceFps: source?.type === "media-source" ? round(num(source.framesPerSecond)) : null,
        fps: round(num(s.framesPerSecond) ?? ratePerSec(frames, prev?.frames, dt), 0),
        width: num(s.frameWidth),
        height: num(s.frameHeight),
        bitrateKbps: bitrate === null ? null : round((bitrate * 8) / 1000),
        availableKbps: available === null ? null : Math.round(available / 1000),
        encodeMs:
          dEnc !== null && dFrames !== null && dFrames > 0 ? round((dEnc / dFrames) * 1000, 1) : null,
        codec,
        encoder: str(s.encoderImplementation),
        limitationReason: reason,
        nackCount: num(s.nackCount),
        pliCount: num(s.pliCount),
      };
      prevStore.set(s.id, { ts: s.timestamp, bytes: bytes ?? undefined, frames: frames ?? undefined, codecTime: encTime ?? undefined });
    } else if (s.type === "inbound-rtp") {
      const bytes = num(s.bytesReceived);
      const frames = num(s.framesDecoded);
      const decTime = num(s.totalDecodeTime);
      const jbDelay = num(s.jitterBufferDelay);
      const jbCount = num(s.jitterBufferEmittedCount);
      const lost = num(s.packetsLost);
      const received = num(s.packetsReceived);
      const dFrames = frames !== null && prev?.frames !== undefined ? frames - prev.frames : null;
      const dDec = decTime !== null && prev?.codecTime !== undefined ? decTime - prev.codecTime : null;
      const dJbDelay = jbDelay !== null && prev?.jbDelay !== undefined ? jbDelay - prev.jbDelay : null;
      const dJbCount = jbCount !== null && prev?.jbCount !== undefined ? jbCount - prev.jbCount : null;
      const dLost = lost !== null && prev?.lost !== undefined ? lost - prev.lost : null;
      const dRecv = received !== null && prev?.received !== undefined ? received - prev.received : null;
      const bitrate = ratePerSec(bytes, prev?.bytes, dt);
      const jitter = num(s.jitter);
      inbound.push({
        fps: round(num(s.framesPerSecond) ?? ratePerSec(frames, prev?.frames, dt), 0),
        width: num(s.frameWidth),
        height: num(s.frameHeight),
        bitrateKbps: bitrate === null ? null : round((bitrate * 8) / 1000),
        lossPct:
          dLost !== null && dRecv !== null && dLost + dRecv > 0
            ? round((Math.max(0, dLost) / (dLost + dRecv)) * 100, 1)
            : null,
        jitterMs: jitter === null ? null : round(jitter * 1000, 1),
        jitterBufferMs:
          dJbDelay !== null && dJbCount !== null && dJbCount > 0
            ? round((dJbDelay / dJbCount) * 1000)
            : null,
        decodeMs:
          dDec !== null && dFrames !== null && dFrames > 0 ? round((dDec / dFrames) * 1000, 1) : null,
        framesDropped: num(s.framesDropped),
        freezeCount: num(s.freezeCount),
        codec,
        decoder: str(s.decoderImplementation),
      });
      prevStore.set(s.id, {
        ts: s.timestamp,
        bytes: bytes ?? undefined,
        frames: frames ?? undefined,
        codecTime: decTime ?? undefined,
        jbDelay: jbDelay ?? undefined,
        jbCount: jbCount ?? undefined,
        lost: lost ?? undefined,
        received: received ?? undefined,
      });
    }
  }

  const snapshot: VideoStatsSnapshot = { out, inbound, rttMs: round(rttMs), hints: [] };
  snapshot.hints = diagnose(snapshot);
  return snapshot;
}

// Человекочитаемые выводы: что вероятнее всего мешает плавности.
export function diagnose(s: VideoStatsSnapshot, targetFps?: number, maxKbps?: number): string[] {
  const hints: string[] = [];
  const o = s.out;
  if (o) {
    if (o.limitationReason === "cpu") {
      hints.push(t("video.hint.encoderCapacity"));
    } else if (o.limitationReason === "bandwidth") {
      hints.push(t("video.hint.bandwidth"));
    }
    if (maxKbps !== undefined && o.availableKbps !== null && o.availableKbps > 0 && o.availableKbps < maxKbps * 0.7 && o.limitationReason === "bandwidth") {
      hints.push(t("video.hint.bandwidthEstimate"));
    }
    if ((o.encodeMs ?? 0) > 1000 / Math.max(1, targetFps ?? 60)) {
      hints.push(t("video.hint.encodeTime"));
    }
  }
  if (s.rttMs !== null && s.rttMs > 100) {
    hints.push(t("video.hint.rtt"));
  }
  for (const i of s.inbound) {
    if ((i.lossPct ?? 0) > 2) hints.push(t("video.hint.packetLoss"));
    if ((i.jitterBufferMs ?? 0) > 150) hints.push(t("video.hint.jitterBuffer"));
    if ((i.freezeCount ?? 0) > 0) hints.push(t("video.hint.freeze"));
    if ((i.decodeMs ?? 0) > 16) hints.push(t("video.hint.decodeTime"));
  }
  return Array.from(new Set(hints));
}

export class VideoStatsCollector {
  private prev = new WeakMap<RTCPeerConnection, Map<string, Prev>>();

  async collect(
    streams: Array<{ pc: RTCPeerConnection; track: MediaStreamTrack }>,
    recent?: OutboundVideoStats[],
  ): Promise<VideoStatsSnapshot> {
    let out: OutboundVideoStats | null = null;
    const inbound: InboundVideoStats[] = [];
    let rttMs: number | null = null;
    for (const { pc, track } of streams) {
      try {
        const report = await pc.getStats(track);
        let previous = this.prev.get(pc);
        if (!previous) this.prev.set(pc, previous = new Map());
        const snap = summarizeReport(report as unknown as ReportLike, previous);
        if (snap.out && (!out || (snap.out.bitrateKbps ?? 0) > (out.bitrateKbps ?? 0))) out = snap.out;
        inbound.push(...snap.inbound);
        if (snap.rttMs !== null) rttMs = rttMs === null ? snap.rttMs : Math.max(rttMs, snap.rttMs);
      } catch {
        /* PC закрыт — пропускаем */
      }
    }
    const result: VideoStatsSnapshot = { out, inbound, rttMs, hints: [], recent };
    result.hints = diagnose(result);
    return result;
  }

  reset(): void {
    this.prev = new WeakMap();
  }
}

// Форматирование для вывода в настройках.
export function formatOutbound(o: OutboundVideoStats): string {
  const res = o.width && o.height ? `${o.width}×${o.height}` : "—";
  const parts = [
    `${res} @ ${o.fps ?? "—"} FPS`,
    t("video.stats.rate", { value: o.bitrateKbps !== null ? (o.bitrateKbps / 1000).toFixed(1) : "—" }),
    o.availableKbps !== null ? t("video.stats.bandwidth", { value: (o.availableKbps / 1000).toFixed(1) }) : null,
    o.encodeMs !== null ? t("video.stats.encode", { value: o.encodeMs }) : null,
    o.codec ? `${o.codec}${o.encoder ? ` (${o.encoder})` : ""}` : null,
    t("video.stats.limit", { value: o.limitationReason ?? "—" }),
    o.nackCount !== null ? `NACK ${o.nackCount}` : null,
    o.pliCount !== null ? `PLI ${o.pliCount}` : null,
  ];
  return parts.filter(Boolean).join(" · ");
}

export function formatInbound(i: InboundVideoStats): string {
  const res = i.width && i.height ? `${i.width}×${i.height}` : "—";
  const parts = [
    `${res} @ ${i.fps ?? "—"} FPS`,
    t("video.stats.rate", { value: i.bitrateKbps !== null ? (i.bitrateKbps / 1000).toFixed(1) : "—" }),
    i.lossPct !== null ? t("video.stats.loss", { value: i.lossPct }) : null,
    i.jitterMs !== null ? t("video.stats.jitter", { value: i.jitterMs }) : null,
    i.jitterBufferMs !== null ? t("video.stats.buffer", { value: i.jitterBufferMs }) : null,
    i.decodeMs !== null ? t("video.stats.decode", { value: i.decodeMs }) : null,
    i.codec ? `${i.codec}${i.decoder ? ` (${i.decoder})` : ""}` : null,
    i.framesDropped ? t("video.stats.dropped", { value: i.framesDropped }) : null,
    i.freezeCount ? t("video.stats.freezes", { value: i.freezeCount }) : null,
  ];
  return parts.filter(Boolean).join(" · ");
}
