import { describe, expect, it, vi } from "vitest";
import { collectVoiceLinks, readVoiceLink } from "./connectionStats";

function report(...stats: Record<string, unknown>[]): RTCStatsReport {
  return new Map(stats.map((item, index) => [String(index), item])) as RTCStatsReport;
}
const pair = { id: "pair", type: "candidate-pair", state: "succeeded", nominated: true, currentRoundTripTime: 0.027 };
const audio = { type: "remote-inbound-rtp", kind: "audio", roundTripTime: 0.046, fractionLost: 0.035 };
const pc = (stats: RTCStatsReport) => ({
  connectionState: "connected", getStats: vi.fn(async () => stats),
} as unknown as RTCPeerConnection);

describe("live voice latency", () => {
  it("uses the current route, excluding stale nominees and video losses", () => {
    const value = readVoiceLink(report(
      pair, { ...pair, id: "old", currentRoundTripTime: 1.2 },
      { type: "transport", selectedCandidatePairId: "pair" },
      audio, { ...audio, kind: "video", fractionLost: 0.99 },
    ));
    expect(value.rttMs).toBe(27);
    expect(value.outboundLoss).toBeCloseTo(3.5);
  });
  it("falls back to the audio report without guessing between ICE pairs", () => {
    const value = readVoiceLink(report(audio, pair, { ...pair, id: "other" }));
    expect(value.rttMs).toBe(46);
    expect(readVoiceLink(report({ ...audio, fractionLost: 0 })).outboundLoss).toBe(0);
    expect(readVoiceLink(report({ ...pair, state: "failed" }, { ...audio, roundTripTime: -1, fractionLost: NaN })))
      .toEqual({ rttMs: null, outboundLoss: null });
  });
  it("distinguishes the server from the slowest direct peer and handles leaving", async () => {
    const fast = pc(report(pair));
    const slow = pc(report(audio));
    expect(await collectVoiceLinks([null, fast], true)).toEqual({ route: "server", rttMs: 27, outboundLoss: null });
    expect(await collectVoiceLinks([fast], false)).toMatchObject({ route: "peer", rttMs: 27 });
    expect(await collectVoiceLinks([fast, slow], false)).toMatchObject({ route: "peers", rttMs: 46 });
    vi.mocked(slow.getStats).mockRejectedValueOnce(new Error("closed"));
    expect(await collectVoiceLinks([slow], false)).toEqual({ route: "peer", rttMs: null, outboundLoss: null });
  });
});
