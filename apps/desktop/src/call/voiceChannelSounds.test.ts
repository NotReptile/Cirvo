import { describe, expect, it } from "vitest";
import { createRoomSoundTracker, roomTransitionSounds } from "./voiceChannelSounds";
import type { VoiceParticipant, VoiceSnapshot } from "./voiceChannelManager";

function participant(userId: string, sessionId = userId, bot?: string): VoiceParticipant {
  return { userId, sessionId, username: userId, joinedAt: "2026-01-01T10:00:00Z", bot };
}

const self = participant("self");
const viewer = participant("viewer");
const active: VoiceSnapshot = {
  state: "active", channelId: "room", selfSessionId: self.sessionId,
  participants: [self, viewer], muted: false, cameraOn: false, screenSharing: false, error: null,
  voiceJoinSound: "bell", voiceLeaveSound: "tap",
};

describe("channel sound transitions", () => {
  it("distinguishes membership events even when both directions use the same channel melody", () => {
    const observed: string[] = [];
    const tracker = createRoomSoundTracker(cue => observed.push([cue.channelId, cue.event, cue.sound].join("/")));
    const one = { ...active, voiceLeaveSound: "bell" as const, participants: [self] };
    const many = { ...one, participants: [self, viewer, participant("third")] };
    tracker(one);
    tracker(many);
    tracker({...many, participants:[...many.participants]});
    tracker(one);
    tracker({ ...active, state:"joining" });
    tracker({ ...one, channelId:"next" });
    tracker(null);
    expect(observed).toEqual(["room/join/bell","room/otherJoin/bell","room/otherLeave/bell","next/move/move","next/leave/bell"]);
  });

  it("waits for the new channel before playing one move cue", () => {
    const cues = createRoomSoundTracker();
    const next = { ...active, channelId: "next" };
    expect(cues(active)).toEqual(["bell"]);
    expect(cues({ ...active, pendingChannelId: next.channelId })).toEqual([]);
    expect(cues({ ...next, state: "joining" })).toEqual([]);
    expect(cues(next)).toEqual(["move"]);
    expect(cues(next)).toEqual([]);
    expect(cues({ ...active, state: "joining" })).toEqual([]);
    expect(cues(null)).toEqual(["tap"]);
  });
  it("plays exactly the configured arrival and departure to both clients", () => {
    const initial = { ...active, participants: [self] };
    const arrival = { ...active, selfSessionId: viewer.sessionId };
    expect(roomTransitionSounds(null, { ...arrival, state: "joining" })).toEqual([]);
    expect(roomTransitionSounds(initial, active)).toEqual(["bell"]);
    expect(roomTransitionSounds({ ...arrival, state: "joining" }, arrival)).toEqual(["bell"]);
    expect(roomTransitionSounds(active, initial)).toEqual(["tap"]);
    const leaving = { ...arrival, state: "leaving" } as const;
    expect(roomTransitionSounds(arrival, leaving)).toEqual(["tap"]);
    expect(roomTransitionSounds(leaving, null)).toEqual([]);
  });

  it("uses the source and destination settings when moving and backfills older channels", () => {
    const other = { ...active, channelId: "second", voiceJoinSound: undefined, voiceLeaveSound: undefined };
    expect(roomTransitionSounds(active, other)).toEqual(["move"]);
    expect(roomTransitionSounds(active, { ...other, voiceJoinSound: "off" })).toEqual(["tap"]);
    expect(roomTransitionSounds({ ...active, voiceLeaveSound: "off" }, other)).toEqual(["rise"]);
    expect(roomTransitionSounds(other, null)).toEqual(["fall"]);
    expect(roomTransitionSounds(null, { ...active, voiceJoinSound: "off" })).toEqual(["off"]);
  });

  it("ignores camera updates, duplicate sessions, bots and media reconnections", () => {
    const sameRoom = { ...active, state: "media-reconnecting" } as const;
    expect(roomTransitionSounds(active, sameRoom)).toEqual([]);
    expect(roomTransitionSounds(sameRoom, active)).toEqual([]);
    expect(roomTransitionSounds(active, { ...active, participants: [
      { ...viewer, cameraOn: true }, self, participant("viewer", "another-session"), participant("music", "bot", "music"),
    ] })).toEqual([]);
  });
});
