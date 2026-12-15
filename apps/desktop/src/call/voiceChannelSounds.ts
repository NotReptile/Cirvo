import type { VoiceSnapshot } from "./voiceChannelManager";

export const channelSoundOptions = ["rise", "fall", "bell", "tap", "off"] as const;
export type ChannelSound = typeof channelSoundOptions[number];
export type LocalVoiceSound = ChannelSound | "move" | "mute" | "unmute" | "deafen" | "undeafen";
export interface ChannelSoundSettings {
  voiceJoinSound?: ChannelSound;
  voiceLeaveSound?: ChannelSound;
}

function connected(room: VoiceSnapshot | null): room is VoiceSnapshot & { channelId: string } {
  return !!room?.channelId && (room.state === "active" || room.state === "media-reconnecting");
}

function otherListeners(room: VoiceSnapshot): Set<string> {
  const self = room.participants.find(p => p.sessionId === room.selfSessionId)?.userId;
  return new Set(room.participants.filter(p => !p.bot && p.userId !== self).map(p => p.userId));
}

export interface RoomCue {
  event: "join" | "leave" | "move" | "otherJoin" | "otherLeave";
  sound: LocalVoiceSound;
  channelId: string;
}

// Compare people after the initial roster arrives. Media state and duplicate roster updates are silent.
function roomCues(previous: VoiceSnapshot | null, next: VoiceSnapshot | null): RoomCue[] {
  if (connected(previous) && connected(next) && previous.channelId !== next.channelId) {
    const leave = previous.voiceLeaveSound ?? "fall";
    const join = next.voiceJoinSound ?? "rise";
    const sound = leave === "off" ? join : join === "off" ? leave : "move";
    return [{ event: "move", sound, channelId: next.channelId }];
  }
  if (!connected(next)) {
    return connected(previous)
      ? [{ event: "leave", sound: previous.voiceLeaveSound ?? "fall", channelId: previous.channelId }]
      : [];
  }
  const channelId = next.channelId;
  if (!connected(previous)) return [{ event: "join", sound: next.voiceJoinSound ?? "rise", channelId }];
  if (previous.participants === next.participants) return [];
  const before = otherListeners(previous);
  const after = otherListeners(next);
  const cues: RoomCue[] = [];
  if ([...before].some(id => !after.has(id))) {
    cues.push({ event: "otherLeave", sound: next.voiceLeaveSound ?? "fall", channelId });
  }
  if ([...after].some(id => !before.has(id))) {
    cues.push({ event: "otherJoin", sound: next.voiceJoinSound ?? "rise", channelId });
  }
  return cues;
}

export function roomTransitionSounds(previous: VoiceSnapshot | null, next: VoiceSnapshot | null,
  play?: (cue: RoomCue) => void): LocalVoiceSound[] {
  const cues = roomCues(previous, next);
  if (play) cues.forEach(play);
  return cues.map(cue => cue.sound);
}

// Переход через joining должен прозвучать один раз, когда известен результат.
export function createRoomSoundTracker(play?: (cue: RoomCue) => void) {
  let last: VoiceSnapshot | null = null;
  return (next: VoiceSnapshot | null): LocalVoiceSound[] => {
    if (next?.state === "joining") return [];
    const cues = roomTransitionSounds(last, next, play);
    last = next;
    return cues;
  };
}
