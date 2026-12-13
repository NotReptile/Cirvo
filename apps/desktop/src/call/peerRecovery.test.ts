import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CallManager } from "./callManager";
import { VoiceChannelManager, type VoiceParticipant } from "./voiceChannelManager";
import type { HttpClient } from "../network/httpClient";
import type { RealtimeClient, RealtimeEvent } from "../realtime/realtimeClient";

class Peer {
  static instances: Peer[] = [];
  connectionState: RTCPeerConnectionState = "new";
  signalingState: RTCSignalingState = "stable";
  localDescription: RTCSessionDescriptionInit | null = null;
  remoteDescription: RTCSessionDescriptionInit | null = null;
  onconnectionstatechange: (() => void) | null = null;
  onnegotiationneeded: (() => Promise<void>) | null = null;
  offers = 0;
  rollbacks = 0;
  closed = false;
  readonly senders: Array<{ track: MediaStreamTrack }> = [];
  readonly createOffer = vi.fn(async (options?: RTCOfferOptions): Promise<RTCSessionDescriptionInit> => ({
    type: "offer",
    sdp: `${options?.iceRestart ? "restart" : "offer"}-${++this.offers}`,
  }));
  readonly setRemoteDescription = vi.fn(async (sdp: RTCSessionDescriptionInit) => {
    if (this.closed) throw new Error("peer closed");
    if (sdp.type === "offer" && this.signalingState === "have-local-offer") {
      this.localDescription = null;
      this.rollbacks++;
    }
    this.remoteDescription = sdp;
    this.signalingState = sdp.type === "offer" ? "have-remote-offer" : "stable";
  });

  constructor() { Peer.instances.push(this); }
  async createAnswer(): Promise<RTCSessionDescriptionInit> { return { type: "answer", sdp: "answer" }; }
  async setLocalDescription(sdp?: RTCSessionDescriptionInit) {
    if (this.closed) throw new Error("peer closed");
    const description = sdp ?? (this.signalingState === "have-remote-offer"
      ? await this.createAnswer()
      : await this.createOffer());
    if (description.type === "rollback") this.rollbacks++;
    this.localDescription = description.type === "rollback" ? null : description;
    this.signalingState = description.type === "offer" ? "have-local-offer" : "stable";
  }
  getStats() { return Promise.resolve(new Map()); }
  getSenders() { return this.senders; }
  addTrack(track: MediaStreamTrack) { this.senders.push({ track }); }
  close() {
    this.closed = true;
    this.changeState("closed");
  }
  changeState(state: RTCPeerConnectionState) {
    this.connectionState = state;
    this.onconnectionstatechange?.();
  }
}

function fixture() {
  let dispatch = (_event: RealtimeEvent) => {};
  const post = vi.fn(async () => ({ id: "call", startedAt: "2026-12-01T10:00:00Z" }));
  const http = { get: vi.fn(async () => ({ iceServers: [] })), post };
  const send = vi.fn((_event: string, _payload: unknown) => true);
  const realtime = {
    send,
    subscribe: (listener: typeof dispatch) => {
      dispatch = listener;
      return () => { dispatch = () => {}; };
    },
  };
  return {
    http: http as unknown as HttpClient, realtime: realtime as unknown as RealtimeClient,
    post, send,
    emit: (event: string, payload: unknown) => dispatch({
      event, payload,
    } as RealtimeEvent),
  };
}

function microphone() {
  const mic = { enabled: true, kind: "audio", stop: vi.fn() };
  return { mic, stream: { getTracks: () => [mic], getAudioTracks: () => [mic] } };
}

async function establishCall() {
  const transport = fixture();
  const call = new CallManager(transport.http, transport.realtime);
  const { mic, stream } = microphone();
  Object.assign(call, { localStream: stream });
  await call.placeCall("other-user");
  const pc = Peer.instances.at(-1)!;
  transport.emit("call.answer", {
    call_id: "call", from_user_id: "other-user", from_session_id: "other-session",
    sdp: { type: "answer", sdp: "initial" },
  });
  await vi.advanceTimersByTimeAsync(0);
  pc.changeState("connected");
  transport.send.mockClear();
  return { ...transport, call, pc, mic, stream };
}

const member = (sessionId: string): VoiceParticipant => ({
  sessionId, userId: `user-${sessionId}`, username: sessionId, joinedAt: "2026-12-01T10:00:00Z",
});

function meshClient(id: string, otherIds: string[]) {
  const transport = fixture();
  const manager = new VoiceChannelManager(transport.http, transport.realtime);
  const self = member(id);
  const others = otherIds.map(member);
  Object.assign(manager, {
    snapshot: { ...manager.getSnapshot(), state: "active", channelId: "room", selfSessionId: id, participants: [self, ...others] },
  });
  // Use the manager's actual mesh entry point with a fixed participant roster.
  const internals = manager as unknown as {
    dialPeer(participant: VoiceParticipant): Promise<void>;
    peers: Map<string, { callId: string; pc: Peer }>;
  };
  return { ...transport, manager, internals, others, id };
}

function meshLink(a: ReturnType<typeof meshClient>, b: ReturnType<typeof meshClient>) {
  for (const [source, target] of [[a, b], [b, a]]) {
    source.send.mockImplementation((event, payload) => {
      const envelope = payload as { target_session_id?: string };
      if (envelope.target_session_id === target.id) {
        target.emit(event, { ...envelope, from_session_id: source.id });
      }
      return true;
    });
  }
}

beforeEach(() => {
  vi.useFakeTimers();
  Peer.instances = [];
  vi.stubGlobal("RTCPeerConnection", Peer);
  vi.stubGlobal("MediaStream", class { getTracks() { return []; } });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("private call recovery", () => {
  it("preserves the call and its media during a brief outage and an ICE restart", async () => {
    const { call, pc, send, emit, mic, stream } = await establishCall();
    const start = Date.parse("2026-12-01T10:00:00Z");
    call.setMute(true);
    call.setDeafened(true);
    pc.changeState("disconnected");
    await vi.advanceTimersByTimeAsync(4_000);
    expect(call.getSnapshot()).toMatchObject({ state: "active", recovering: true, startedAt: start, muted: true });
    expect(send).not.toHaveBeenCalled();
    pc.changeState("connected");
    await vi.advanceTimersByTimeAsync(2_000);
    expect(call.getSnapshot().recovering).toBe(false);
    expect(send).not.toHaveBeenCalled();

    pc.changeState("failed");
    await vi.advanceTimersByTimeAsync(5_000);
    expect(pc.createOffer).toHaveBeenLastCalledWith({ iceRestart: true });
    const payload = send.mock.calls.find(([event]) => event === "call.offer")![1] as {
      call_id: string; sdp: { negotiationId: string };
    };
    expect(payload.call_id).toBe("call");
    emit("call.answer", {
      call_id: "call", from_session_id: "other-session",
      sdp: { type: "answer", sdp: "restart answer", negotiationId: payload.sdp.negotiationId },
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(pc.remoteDescription?.sdp).toBe("restart answer");
    pc.changeState("connected");
    await vi.advanceTimersByTimeAsync(25_000);
    expect(call.getSnapshot()).toMatchObject({ state: "active", recovering: false, startedAt: start, muted: true });
    call.setMute(false);
    expect(mic.enabled).toBe(false);
    expect(call.getLocalStream()).toBe(stream);
    expect(mic.stop).not.toHaveBeenCalled();
    expect(Peer.instances).toEqual([pc]);
    call.dispose();
  });

  it("bounds its retries and rejects an answer belonging to the previous restart", async () => {
    const { call, pc, post, send, emit, mic } = await establishCall();
    pc.changeState("disconnected");
    await vi.advanceTimersByTimeAsync(13_000);
    const offers = send.mock.calls.filter(([event]) => event === "call.offer");
    expect(offers).toHaveLength(2);
    expect(pc.rollbacks).toBe(1);
    const first = offers[0][1] as { sdp: { negotiationId: string } };
    emit("call.answer", {
      call_id: "call", from_session_id: "other-session",
      sdp: { type: "answer", sdp: "stale", negotiationId: first.sdp.negotiationId },
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(pc.remoteDescription?.sdp).toBe("initial");
    await vi.advanceTimersByTimeAsync(8_000);
    expect(call.getSnapshot()).toMatchObject({ state: "ended", recovering: false, endedReason: "peer_failed" });
    expect(send).toHaveBeenCalledWith("call.hangup", expect.objectContaining({ call_id: "call" }));
    expect(post).toHaveBeenCalledWith("/api/v1/calls/call/end", { reason: "peer_failed" });
    expect(pc.closed).toBe(true);
    expect(mic.stop).toHaveBeenCalledOnce();
  });

  it("cancels a suspended restart when the user hangs up", async () => {
    const { call, pc, send } = await establishCall();
    let resume!: (sdp: RTCSessionDescriptionInit) => void;
    pc.createOffer.mockImplementationOnce(() => new Promise(resolve => { resume = resolve; }));
    pc.changeState("disconnected");
    await vi.advanceTimersByTimeAsync(5_000);
    expect(pc.createOffer).toHaveBeenLastCalledWith({ iceRestart: true });
    call.hangup();
    resume({ type: "offer", sdp: "late" });
    await vi.advanceTimersByTimeAsync(25_000);
    expect(send.mock.calls.map(([event]) => event)).toEqual(["call.hangup"]);
    expect(call.getSnapshot()).toMatchObject({ state: "idle", recovering: false });
  });

  it("retries after signaling was offline during the first restart", async () => {
    const { call, pc, send } = await establishCall();
    send.mockReturnValueOnce(false);
    pc.changeState("failed");
    await vi.advanceTimersByTimeAsync(5_000);
    expect(pc.signalingState).toBe("stable");
    expect(pc.rollbacks).toBe(1);
    await vi.advanceTimersByTimeAsync(8_000);
    expect(pc.signalingState).toBe("have-local-offer");
    expect(send.mock.calls.map(([event]) => event)).toEqual(["call.offer", "call.offer"]);
    call.dispose();
  });
});

describe("mesh recovery", () => {
  it("negotiates through simultaneous ICE restarts without replacing the peer or rejoining", async () => {
    const a = meshClient("a", ["b"]);
    const b = meshClient("b", ["a"]);
    meshLink(a, b);
    await a.internals.dialPeer(a.others[0]);
    await vi.advanceTimersByTimeAsync(0);
    const aPeer = a.internals.peers.get("b")!;
    const bPeer = b.internals.peers.get("a")!;
    expect(aPeer.callId).toBe(bPeer.callId);
    expect(aPeer.pc.signalingState).toBe("stable");
    expect(bPeer.pc.signalingState).toBe("stable");
    aPeer.pc.changeState("connected");
    bPeer.pc.changeState("connected");
    const restartOffers: Array<() => void> = [];
    for (const source of [a, b]) {
      const relay = source.send.getMockImplementation()!;
      source.send.mockImplementation((event, payload) => {
        if (event === "voice.offer") {
          restartOffers.push(() => relay(event, payload));
          return true;
        }
        return relay(event, payload);
      });
    }
    aPeer.pc.changeState("disconnected");
    bPeer.pc.changeState("failed");
    await vi.advanceTimersByTimeAsync(5_000);
    expect(restartOffers).toHaveLength(2);
    for (const deliverOffer of restartOffers) deliverOffer();
    await vi.advanceTimersByTimeAsync(0);
    expect(aPeer.pc.createOffer).toHaveBeenLastCalledWith({ iceRestart: true });
    expect(bPeer.pc.createOffer).toHaveBeenLastCalledWith({ iceRestart: true });
    expect(aPeer.pc.rollbacks).toBe(0);
    expect(bPeer.pc.rollbacks).toBe(1);
    expect(aPeer.pc.signalingState).toBe("stable");
    expect(bPeer.pc.signalingState).toBe("stable");
    aPeer.pc.changeState("connected");
    bPeer.pc.changeState("connected");
    await vi.advanceTimersByTimeAsync(23_000);
    expect(a.internals.peers.get("b")).toBe(aPeer);
    expect(b.internals.peers.get("a")).toBe(bPeer);
    expect(a.manager.getSnapshot()).toMatchObject({ state: "active", channelId: "room" });
    expect(a.post).not.toHaveBeenCalled();
    expect(b.post).not.toHaveBeenCalled();
  });

  it("cancels pending restarts when leaving the room", async () => {
    const { manager, internals, send, others } = meshClient("a", ["b"]);
    await internals.dialPeer(others[0]);
    const peer = internals.peers.get("b")!;
    peer.pc.changeState("disconnected");
    send.mockClear();
    await manager.leave();
    await vi.advanceTimersByTimeAsync(25_000);
    expect(send.mock.calls.map(([event]) => event)).toEqual(["voice.hangup"]);
    expect(peer.pc.closed).toBe(true);
    expect(internals.peers.size).toBe(0);
  });
});
