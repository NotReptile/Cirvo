import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readAudioUpdate, VoiceAudioPublisher } from "./voiceAudioStatus";
import { VoiceChannelManager } from "./voiceChannelManager";

const room = (id = "A", audioRevision = 0, selfMuted = false, selfDeafened = false) => ({
  channelId: id, leaseOwner: "owner", others: [],
  self: {
    membershipId: `entry-${id}`, audioRevision, selfMuted, selfDeafened,
    userId: "self", sessionId: "device", username: "test", joinedAt: "2026-12-03T00:00:00Z",
  },
});

describe("channel-visible audio status", () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it("only accepts explicit switches for a particular membership and strips signaling fields", () => {
    const status = room().self;
    expect(readAudioUpdate({ ...status, speaking: true, cameraOn: true })).toEqual({
      membershipId: "entry-A", selfMuted: false, selfDeafened: false, audioRevision: 0,
    });
    for (const patch of [{ membershipId: "" }, { selfMuted: undefined }, { selfDeafened: 1 },
      { audioRevision: -1 }, { audioRevision: 0.5 }, { audioRevision: 2 ** 53 }]) {
      expect(readAudioUpdate({ ...status, ...patch })).toBeNull();
    }
  });

  it("never probes a legacy server, a session without a lease or an unchanged initial state", async () => {
    const put = vi.fn();
    const publisher = new VoiceAudioPublisher({ put });
    publisher.reconcile({ ...room(), self: { membershipId: "legacy" } }, true, true);
    publisher.set(false, true);
    await vi.advanceTimersByTimeAsync(500);
    publisher.reconcile({ ...room(), leaseOwner: undefined }, true, true);
    await vi.advanceTimersByTimeAsync(500);
    publisher.reconcile(room(), false, false);
    await vi.advanceTimersByTimeAsync(500);
    expect(put).not.toHaveBeenCalled();
  });

  it("coalesces a mic check and its restoration without exporting monitoring, PTT or VAD", async () => {
    const put = vi.fn();
    const post = vi.fn(async () => room());
    const get = vi.fn(async (path: string) => path === "/api/v1/media/config" ? { iceServers: [] } : { item: room() });
    const http = { put, post, get, del: vi.fn(async () => {}) };
    const manager = new VoiceChannelManager(http as any, { subscribe: () => () => {} } as any);
    const mic = { enabled: true, stop: vi.fn() };
    (manager as any).localStream = { getTracks: () => [mic], getAudioTracks: () => [mic] };
    await manager.join("A");
    manager.setMute(true);
    manager.setDeafened(true, true);
    manager.setDeafened(true, true);
    await vi.advanceTimersByTimeAsync(300);
    expect(put.mock.calls).toEqual([["/api/v1/channels/A/voice/audio", {
      membershipId: "entry-A", leaseOwner: "owner", selfMuted: true, selfDeafened: true, audioRevision: 1,
    }]]);
    manager.setDeafened(false);
    manager.setMute(false);
    await vi.advanceTimersByTimeAsync(300);
    expect(put).toHaveBeenCalledTimes(2);
    expect(put.mock.calls[1][1]).toEqual({
      membershipId: "entry-A", leaseOwner: "owner", selfMuted: false, selfDeafened: false, audioRevision: 2,
    });
    manager.setMute(true);
    await manager.leave();
    await vi.advanceTimersByTimeAsync(500);
    expect(put).toHaveBeenCalledTimes(2);
  });

  it("serializes updates, ignores a stale reconnect and publishes the latest choice", async () => {
    let finish!: () => void;
    const put = vi.fn().mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve; }));
    const publisher = new VoiceAudioPublisher({ put });
    publisher.reconcile(room("A", 3), false, false);
    publisher.set(true, false);
    await vi.advanceTimersByTimeAsync(200);
    publisher.reconcile(room("A", 3), true, false);
    publisher.set(true, true);
    await vi.advanceTimersByTimeAsync(500);
    expect(put).toHaveBeenCalledTimes(1);
    finish();
    await vi.advanceTimersByTimeAsync(300);
    expect(put).toHaveBeenCalledTimes(2);
    expect(put.mock.calls[1][1]).toMatchObject({ audioRevision: 5, selfMuted: true, selfDeafened: true });
    publisher.reconcile(room("A", 4, true), true, true);
    await vi.advanceTimersByTimeAsync(300);
    expect(put).toHaveBeenCalledTimes(2);
    publisher.reconcile(room("A", 6), true, true);
    await vi.advanceTimersByTimeAsync(300);
    expect(put.mock.calls[2][1].audioRevision).toBe(7);
  });

  it("does not retry a revoked lease or a late failure after a move", async () => {
    let fail!: (e: unknown) => void;
    const put = vi.fn().mockImplementationOnce(() => new Promise<void>((_, reject) => { fail = reject; }))
      .mockRejectedValueOnce({ status: 409 });
    const publisher = new VoiceAudioPublisher({ put });
    publisher.reconcile(room(), true, false);
    await vi.advanceTimersByTimeAsync(200);
    publisher.reconcile(room("B"), false, true);
    fail({ status: 503 });
    await vi.advanceTimersByTimeAsync(30_000);
    expect(put.mock.calls.map(([, body]) => [body.membershipId, body.audioRevision])).toEqual([["entry-A", 1], ["entry-B", 1]]);
    publisher.set(false, false);
    await vi.advanceTimersByTimeAsync(300);
    expect(put).toHaveBeenCalledTimes(2);
  });

  it("reconciles an uncertain delivery and bounds backoff after network failures", async () => {
    const put = vi.fn().mockRejectedValue(new Error("network"));
    const publisher = new VoiceAudioPublisher({ put });
    publisher.reconcile(room(), true, false);
    await vi.advanceTimersByTimeAsync(200);
    publisher.set(false, false); // The failed request may already have reached the server.
    await vi.advanceTimersByTimeAsync(60_000);
    expect(put.mock.calls.map(([, body]) => [body.selfMuted, body.audioRevision])).toEqual([
      [true, 1], [false, 2], [false, 3], [false, 4], [false, 5],
    ]);
    publisher.reconcile(room("A", 5), false, false);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(put).toHaveBeenCalledTimes(5);
  });
});
