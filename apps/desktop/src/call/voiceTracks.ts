import {
  applyCodecPreference,
  applySenderTuning,
  scaleDownFor,
  type ResolvedScreenShareCodec,
  type ResolvedScreenShareMode,
} from "./screenShareTuning";
import type { ScreenShareQuality } from "./voiceChannelManager";

export type VoiceVideoSlot = "camera" | "screen";

export interface VoiceTrackSlots {
  microphone: string | null;
  camera: string | null;
  screen: string | null;
  screenAudio: string | null;
}

export interface ScreenEncoding {
  codec: ResolvedScreenShareCodec;
  mode: ResolvedScreenShareMode;
  quality?: ScreenShareQuality;
}

export function publishVoiceTrack(pc: RTCPeerConnection, track: MediaStreamTrack, stream: MediaStream, screen?: ScreenEncoding): void {
  if (track.kind === "audio") {
    pc.addTrack(track, stream);
    return;
  }
  // A new video gets its own m-line and track ID. Replacing the other sender's
  // track would keep its old remote ID and could inherit its encoder limits.
  const quality = screen?.quality;
  const transceiver = pc.addTransceiver(track, {
    direction: "sendonly",
    streams: [stream],
    ...(quality ? { sendEncodings: [{ maxBitrate: quality.maxBitrate, maxFramerate: quality.frameRate,
      scaleResolutionDownBy: scaleDownFor(quality, track.getSettings()) }] } : {}),
  });
  if (screen) {
    applyCodecPreference(transceiver, screen.codec);
    if (quality) void applySenderTuning(transceiver.sender, quality, screen.mode);
  }
}

export function stopVoiceTrack(pc: RTCPeerConnection, track: MediaStreamTrack): void {
  const sender = pc.getSenders().find(candidate => candidate.track === track);
  if (!sender) return;
  const video = track.kind === "video" ? pc.getTransceivers().find(candidate => candidate.sender === sender) : undefined;
  if (video) video.stop();
  else pc.removeTrack(sender);
}
