import type { VoiceSnapshot } from "./voiceChannelManager";

export const channelSoundOptions = ["rise", "fall", "bell", "tap", "off"] as const;
export type ChannelSound = typeof channelSoundOptions[number];
export type LocalVoiceSound = ChannelSound | "move" | "mute" | "unmute" | "deafen" | "undeafen";
export interface ChannelSoundSettings {
  voiceJoinSound?: ChannelSound;
  voiceLeaveSound?: ChannelSound;
}

function connected(room: VoiceSnapshot | null): room is VoiceSnapshot {
  return !!room?.channelId && (room.state === "active" || room.state === "media-reconnecting");
}

function otherListeners(room: VoiceSnapshot): Set<string> {
  const self = room.participants.find(p => p.sessionId === room.selfSessionId)?.userId;
  return new Set(room.participants.filter(p => !p.bot && p.userId !== self).map(p => p.userId));
}

// Compare people after the initial roster arrives. Media state and duplicate roster updates are silent.
export function roomTransitionSounds(previous: VoiceSnapshot | null, next: VoiceSnapshot | null): LocalVoiceSound[] {
  if (connected(previous) && connected(next) && previous.channelId !== next.channelId) {
    const leave = previous.voiceLeaveSound ?? "fall";
    const join = next.voiceJoinSound ?? "rise";
    return [leave === "off" ? join : join === "off" ? leave : "move"];
  }
  const cues: ChannelSound[] = [];
  if (connected(previous) && (!connected(next) || previous.channelId !== next.channelId)) {
    cues.push(previous.voiceLeaveSound ?? "fall");
  }
  if (!connected(next)) return cues;
  if (!connected(previous) || previous.channelId !== next.channelId) {
    cues.push(next.voiceJoinSound ?? "rise");
    return cues;
  }
  if (previous.participants === next.participants) return cues;
  const before = otherListeners(previous);
  const after = otherListeners(next);
  if ([...before].some(id => !after.has(id))) cues.push(next.voiceLeaveSound ?? "fall");
  if ([...after].some(id => !before.has(id))) cues.push(next.voiceJoinSound ?? "rise");
  return cues;
}

// Переход через joining должен прозвучать один раз, когда известен результат.
export function createRoomSoundTracker() {
  let last: VoiceSnapshot | null = null;
  return (next: VoiceSnapshot | null): LocalVoiceSound[] => {
    if (next?.state === "joining") return [];
    const cues = roomTransitionSounds(last, next);
    last = next;
    return cues;
  };
}
