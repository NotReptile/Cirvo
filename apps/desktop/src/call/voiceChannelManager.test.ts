import { expect, it, vi } from "vitest";
import { VoiceChannelManager } from "./voiceChannelManager";
import type { RealtimeEvent } from "../realtime/realtimeClient";

it("mesh initial/renegotiated offers, ICE, answer, state and leave retain channel context", async () => {
  class Peer {
    signalingState = "stable";
    localDescription = { type: "answer", sdp: "QA" };
    onicecandidate: any;
    getSenders() { return []; }
    async setRemoteDescription() {}
    async setLocalDescription() {}
    close() {}
  }
  vi.stubGlobal("RTCPeerConnection", Peer);
  vi.stubGlobal("MediaStream", class { getTracks() { return []; } });
  vi.stubGlobal("document", { body: { appendChild() {} }, createElement() { return { dataset: {}, style: {}, remove() {} }; } });
  const send = vi.fn();
  const post = vi.fn(async () => ({}));
  const manager = new VoiceChannelManager({ post } as any, { send, subscribe: () => () => {} } as any);
  const internal = manager as any;
  internal.snapshot = { ...manager.getSnapshot(), state: "active", channelId: "voice-channel", participants: [] };
  try {
    await internal.dialPeer({ userId: "peer-user", sessionId: "peer-session" });
    const peer = internal.peers.get("peer-session");
    await peer.pc.onnegotiationneeded();
    expect(send.mock.calls.filter(([event]) => event === "voice.offer")).toHaveLength(2);
    peer.pc.onicecandidate({ candidate: { toJSON: () => ({ candidate: "QA" }) } });
    await internal.handleOffer({ call_id: "mesh-call", from_session_id: "peer-session", sdp: { type: "offer", sdp: "QA" } });
    await manager.leave();
    for (const event of ["voice.offer", "voice.ice", "voice.answer", "voice.state", "voice.hangup"]) {
      expect(send).toHaveBeenCalledWith(event, expect.objectContaining({ channel_id: "voice-channel", target_session_id: "peer-session" }));
    }
    expect(post).toHaveBeenCalledWith("/api/v1/channels/voice-channel/voice/leave", {});
  } finally { vi.unstubAllGlobals(); }
});

it("switches with one join request, keeps the microphone and preserves connection after a denied switch", async () => {
  const self = { userId: "self", sessionId: "session", username: "test", joinedAt: "2026-12-03T00:00:00Z" };
  const post = vi.fn(async (path: string) => {
    if (path.includes("/private/")) throw new Error("not visible");
    const channelId = path.split("/")[4];
    return { channelId, self: { ...self, membershipId: channelId }, others: [] };
  });
  const get = vi.fn(async (path: string) => path === "/api/v1/media/config"
    ? { iceServers: [] }
    : { item: { channelId: "second", self: { ...self, membershipId: "second" }, others: [] } });
  const manager = new VoiceChannelManager({ post, get } as any, { subscribe: () => () => {} } as any);
  const mic = { enabled: true, stop: vi.fn() };
  const internal = manager as any;
  internal.localStream = { getTracks: () => [mic], getAudioTracks: () => [mic] };

  await manager.join("first");
  manager.setMute(true);
  await manager.join("second");
  expect(post.mock.calls.map(([path]) => path)).toEqual([
    "/api/v1/channels/first/voice/join",
    "/api/v1/channels/second/voice/join",
  ]);
  expect(manager.getSnapshot()).toMatchObject({ channelId: "second", muted: true, state: "active" });
  expect(mic.enabled).toBe(false);
  expect(mic.stop).not.toHaveBeenCalled();

  await expect(manager.join("private")).rejects.toThrow("not visible");
  expect(manager.getSnapshot()).toMatchObject({ channelId: "second", muted: true, state: "active" });
  expect(mic.stop).not.toHaveBeenCalled();
});

it("attaches an addressed server move without issuing a new join and ignores a different session", async () => {
  const self = { userId: "self", sessionId: "session", username: "test", joinedAt: "2026-12-03T00:00:00Z" };
  const post = vi.fn(async () => ({ channelId: "first", self: { ...self, membershipId: "old" }, others: [] }));
  const get = vi.fn(async (path: string) => path === "/api/v1/media/config"
    ? { iceServers: [] }
    : { item: { channelId: "second", self: { ...self, membershipId: "new" }, others: [] } });
  let onEvent = (_event: RealtimeEvent): void => {};
  const realtime = { subscribe: (listener: typeof onEvent) => { onEvent = listener; return () => {}; } };
  const manager = new VoiceChannelManager({ post, get } as any, realtime as any);
  (manager as any).localStream = { getTracks: () => [], getAudioTracks: () => [] };
  await manager.join("first");

  onEvent({ event: "voice.session_changed", payload: { sessionId: "other-device" } });
  expect(get).not.toHaveBeenCalledWith("/api/v1/voice/session");
  onEvent({ event: "voice.session_changed", payload: { sessionId: "session" } });
  await vi.waitFor(() => {
    expect(manager.getSnapshot()).toMatchObject({ state: "active", channelId: "second" });
  });
  expect(get).toHaveBeenCalledWith("/api/v1/voice/session");
  expect(post).toHaveBeenCalledTimes(1);
});

it("releases a membership created after the user cancels the connection", async () => {
  let resolveJoin!: (result: unknown) => void;
  const post = vi.fn(() => new Promise((resolve) => { resolveJoin = resolve; }));
  const del = vi.fn(async () => {});
  const http = { post, del, get: async () => ({ iceServers: [] }) };
  const manager = new VoiceChannelManager(http as any, { subscribe: () => () => {} } as any);
  const states: string[] = [];
  manager.subscribe((snapshot) => states.push(snapshot.state));
  const mic = { stop: vi.fn() };
  (manager as any).localStream = { getTracks: () => [mic], getAudioTracks: () => [mic] };

  const joining = manager.join("first");
  await vi.waitFor(() => expect(post).toHaveBeenCalledTimes(1));
  const leaving = manager.leave();
  resolveJoin({
    channelId: "first",
    self: { userId: "self", sessionId: "session", membershipId: "new", username: "test", joinedAt: "2026-12-03T00:00:00Z" },
    others: [],
  });
  await Promise.all([joining, leaving]);
  expect(states).toEqual(["idle", "joining", "leaving", "idle"]);
  expect(del).toHaveBeenCalledWith("/api/v1/voice/session?membershipId=new");
  expect(mic.stop).toHaveBeenCalledTimes(1);
});

it("keeps an idle second window from taking over the existing media or its lease", async () => {
  let connect = (_state: string) => {};
  let emit = (_event: RealtimeEvent) => {};
  const self = { userId: "user", sessionId: "same-login", membershipId: "first", username: "qa" };
  const roster = { channelId: "room", self, others: [] };
  const get = vi.fn(async (path: string) => path === "/api/v1/media/config"
    ? { iceServers: [] }
    : { item: { ...roster, leaseOwner: "other-copy", self: { ...self, membershipId: "replaced" } } });
  const post = vi.fn(async (_path: string, body: { leaseOwner: string }) => ({ ...roster, leaseOwner: body.leaseOwner }));
  const del = vi.fn(async () => {});
  const setVoiceLease = vi.fn();
  const manager = new VoiceChannelManager({ get, post, del } as any, {
    subscribe: (listener: typeof emit) => { emit = listener; return () => {}; },
    onConnectionStateChange: (listener: typeof connect) => { connect = listener; return () => {}; },
    setVoiceLease,
  } as any);
  connect("connected");
  expect(get).not.toHaveBeenCalled();
  expect(del).not.toHaveBeenCalled();

  const mic = { stop: vi.fn() };
  (manager as any).localStream = { getTracks: () => [mic], getAudioTracks: () => [mic] };
  await manager.join("room");
  expect(setVoiceLease).toHaveBeenCalledWith("first", expect.any(String));
  emit({ event: "voice.session_changed", payload: { sessionId: "same-login" } });
  await vi.waitFor(() => expect(manager.getSnapshot().state).toBe("idle"));
  expect(del).not.toHaveBeenCalled();
  expect(setVoiceLease).toHaveBeenLastCalledWith(null);
  expect(mic.stop).toHaveBeenCalledTimes(1);
});

it("leaves the moved generation only when it belongs to the same client", async () => {
  const self = { userId: "user", sessionId: "session", membershipId: "first", username: "qa" };
  const roster = { channelId: "room", self, others: [] };
  let owner = "";
  const post = vi.fn(async (_path: string, body: { leaseOwner: string }) => {
    owner = body.leaseOwner;
    return { ...roster, leaseOwner: owner };
  });
  const del = vi.fn(async () => {});
  const get = vi.fn(async (path: string) => path === "/api/v1/media/config"
    ? { iceServers: [] }
    : { item: { ...roster, channelId: "moved-room", leaseOwner: owner, self: { ...self, membershipId: "moved" } } });
  const manager = new VoiceChannelManager({ get, post, del } as any, { subscribe: () => () => {} } as any);
  (manager as any).localStream = { getTracks: () => [], getAudioTracks: () => [] };
  await manager.join("room");
  await manager.leave();
  expect(del.mock.calls).toEqual([["/api/v1/voice/session?membershipId=first"], ["/api/v1/voice/session?membershipId=moved"]]);
  expect(manager.getSnapshot().state).toBe("idle");
});

it("recovers a silent late participant and ignores a roster reply after leaving", async () => {
  vi.useFakeTimers();
  const self = { userId: "self", sessionId: "one", membershipId: "first", username: "one" };
  const other = { userId: "peer", sessionId: "two", membershipId: "second", username: "two" };
  let room = [self];
  let deferred = false;
  let complete!: (reply: unknown) => void;
  const get = vi.fn(async (path: string) => {
    if (!path.endsWith("/participants")) return { iceServers: [] };
    if (deferred) return new Promise(resolve => { complete = resolve; });
    return { items: [...room] };
  });
  const manager = new VoiceChannelManager({
    get, del: async () => {}, post: async () => ({ channelId:"room", self, others:[] }),
  } as any, {subscribe: () => () => {}} as any);
  (manager as any).localStream = { getTracks: () => [], getAudioTracks: () => [] };
  try {
    await manager.join("room");
    room = [self, other];
    await vi.advanceTimersByTimeAsync(15000);
    expect(manager.getSnapshot().participants.map(p => p.sessionId)).toEqual(["one", "two"]);
    deferred = true;
    await vi.advanceTimersByTimeAsync(15000);
    await manager.leave();
    complete({ items: room });
    await vi.advanceTimersByTimeAsync(15000);
    expect(manager.getSnapshot()).toMatchObject({state:"idle", participants:[]});
    expect(get.mock.calls.filter(([url]) => url.endsWith("/participants"))).toHaveLength(3);
  } finally { vi.useRealTimers(); }
});
