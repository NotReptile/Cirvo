import type { HttpClient } from "../network/httpClient";

export interface VoiceAudioFlags {
  selfMuted?: boolean;
  selfDeafened?: boolean;
  audioRevision?: number;
}

export type VoiceAudioUpdate = Required<VoiceAudioFlags> & { membershipId: string };

export function readAudioUpdate(value: unknown): VoiceAudioUpdate | null {
  if (!value || typeof value !== "object") return null;
  const { membershipId, selfMuted, selfDeafened, audioRevision } = value as Partial<VoiceAudioUpdate>;
  if (typeof membershipId !== "string" || !membershipId || typeof selfMuted !== "boolean" ||
    typeof selfDeafened !== "boolean" || typeof audioRevision !== "number" ||
    !Number.isSafeInteger(audioRevision) || audioRevision < 0) return null;
  // No camera, microphone track, speaking or other signaling data enters a peek.
  return { membershipId, selfMuted, selfDeafened, audioRevision };
}

type Switches = Pick<VoiceAudioUpdate, "selfMuted" | "selfDeafened">;
type Membership = { channelId: string; leaseOwner?: string; self: VoiceAudioFlags & { membershipId?: string } };
type Publication = {
  path: string;
  membershipId: string;
  leaseOwner: string;
  revision: number;
  desired: Switches;
  confirmed: Switches | null;
  sending: boolean;
  failures: number;
};

const debounceMs = 140;
const retryMs = [1000, 4000, 12000];

function equal(a: Switches | null, b: Switches): boolean {
  return !!a && a.selfMuted === b.selfMuted && a.selfDeafened === b.selfDeafened;
}

// Only explicit user switches call set(). Never publish VAD, push-to-talk,
// per-peer signaling or the fact that someone is testing their microphone.
export class VoiceAudioPublisher {
  private current?: Publication;
  private timer?: ReturnType<typeof setTimeout>;

  constructor(private readonly http: Pick<HttpClient, "put">) {}

  reconcile(room: Membership, selfMuted: boolean, selfDeafened: boolean): void {
    const status = readAudioUpdate(room.self);
    // Previous servers have no audioRevision. Do not probe a missing endpoint.
    if (!room.leaseOwner || !status) { this.clear(); return; }
    const { audioRevision, membershipId } = status;
    const active = this.current;
    if (active && active.membershipId === membershipId && active.leaseOwner === room.leaseOwner) {
      // A reconnect snapshot can race a PUT already in progress.
      if (active.sending || audioRevision < active.revision && active.confirmed) return;
      active.revision = Math.max(active.revision, audioRevision);
      active.confirmed = status;
      active.desired = { selfMuted, selfDeafened };
      active.failures = 0;
    } else {
      this.clear();
      this.current = {
        path: `/api/v1/channels/${encodeURIComponent(room.channelId)}/voice/audio`,
        leaseOwner: room.leaseOwner, membershipId, revision: audioRevision,
        confirmed: status, desired: { selfMuted, selfDeafened }, sending: false, failures: 0,
      };
    }
    this.schedule(debounceMs);
  }

  set(selfMuted: boolean, selfDeafened: boolean): void {
    const active = this.current;
    if (!active || equal(active.desired, { selfMuted, selfDeafened })) return;
    active.desired = { selfMuted, selfDeafened };
    active.failures = 0;
    this.schedule(debounceMs);
  }

  clear(): void {
    clearTimeout(this.timer);
    this.current = undefined;
  }

  private schedule(delay: number): void {
    clearTimeout(this.timer);
    const active = this.current;
    if (!active || active.sending || equal(active.confirmed, active.desired)) return;
    this.timer = setTimeout(() => void this.publish(active), delay);
  }

  private async publish(active: Publication): Promise<void> {
    if (active !== this.current) return;
    const sent = active.desired;
    active.sending = true;
    try {
      await this.http.put(active.path, {
        membershipId: active.membershipId, leaseOwner: active.leaseOwner,
        selfMuted: sent.selfMuted, selfDeafened: sent.selfDeafened, audioRevision: ++active.revision,
      });
      active.confirmed = sent;
      active.failures = 0;
    } catch (error) {
      if (active !== this.current) return;
      const status = (error as { status?: number } | null)?.status;
      if (status && status >= 400 && status < 500 && status !== 408 && status !== 429) {
        this.clear(); // Lost access, replacement session or older server. Reconcile on reconnect.
        return;
      }
      active.confirmed = null; // A lost response may have applied the previous revision.
      if (equal(active.desired, sent)) active.failures++;
    } finally {
      active.sending = false;
    }
    if (active !== this.current) return;
    const delay = active.failures ? retryMs[active.failures - 1] : debounceMs;
    if (delay !== undefined) this.schedule(delay);
  }
}
