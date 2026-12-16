export interface VoiceLinkStats {
  rttMs: number | null;
  outboundLoss: number | null;
}

export interface ConnectionStats extends VoiceLinkStats {
  route: "server" | "peer" | "peers";
}

function valid(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function maximum(measurements: number[]): number | null {
  return measurements.length ? Math.max(...measurements) : null;
}

// A transport may retain old nominated pairs during a route change. Only
// use the one currently selected, or a single unambiguous active pair.
export function readVoiceLink(report: Pick<RTCStatsReport, "forEach">): VoiceLinkStats {
  const selected = new Set<string>();
  const pairs = new Map<string, number>();
  const nominated: number[] = [];
  const remote: number[] = [];
  const losses: number[] = [];
  report.forEach(stat => {
    if (stat.type === "transport" && stat.selectedCandidatePairId) selected.add(stat.selectedCandidatePairId);
    if (stat.type === "candidate-pair" && stat.state === "succeeded" && valid(stat.currentRoundTripTime)) {
      pairs.set(stat.id, stat.currentRoundTripTime);
      if (stat.nominated) nominated.push(stat.currentRoundTripTime);
    }
    if (stat.type !== "remote-inbound-rtp" || (stat.kind ?? stat.mediaType) !== "audio") return;
    if (valid(stat.roundTripTime)) remote.push(stat.roundTripTime);
    if (valid(stat.fractionLost) && stat.fractionLost <= 1) losses.push(stat.fractionLost * 100);
  });
  const primary = selected.size ? maximum([...selected].map(id => pairs.get(id)).filter(valid))
    : nominated.length === 1 ? nominated[0] : null;
  const seconds = primary ?? maximum(remote);
  return { rttMs: seconds === null ? null : Math.round(seconds * 1000), outboundLoss: maximum(losses) };
}

export async function collectVoiceLinks(
  connections: (RTCPeerConnection | null)[], server: boolean,
): Promise<ConnectionStats> {
  const active = connections.filter((pc): pc is RTCPeerConnection => !!pc && pc.connectionState === "connected");
  const samples = await Promise.all(active.map(async pc => {
    try { return readVoiceLink(await pc.getStats()); }
    catch { return null; } // A peer may leave during sampling.
  }));
  return {
    route: server ? "server" : active.length > 1 ? "peers" : "peer",
    rttMs: maximum(samples.map(sample => sample?.rttMs).filter(valid)),
    outboundLoss: maximum(samples.map(sample => sample?.outboundLoss).filter(valid)),
  };
}
