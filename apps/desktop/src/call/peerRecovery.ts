const DISCONNECT_GRACE_MS = 5_000;
const ICE_RESTART_TIMEOUT_MS = 8_000;
const MAX_ICE_RESTARTS = 2;

export class PeerRecovery {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private attempts = 0;
  private recovering = false;

  constructor(
    private readonly restart: () => void,
    private readonly onChange: (recovering: boolean) => void,
    private readonly onFailure: () => void,
  ) {}

  get active(): boolean {
    return this.recovering;
  }

  connectionChanged(state: RTCPeerConnectionState): void {
    if (state === "connected") {
      if (!this.recovering) return;
      this.cancel();
      this.onChange(false);
    } else if (state === "closed") {
      this.cancel();
      this.onFailure();
    } else if (!this.recovering && (state === "disconnected" || state === "failed")) {
      this.recovering = true;
      this.timer = setTimeout(() => this.tryRestart(), DISCONNECT_GRACE_MS);
      this.onChange(true);
    }
  }

  cancel(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    this.attempts = 0;
    this.recovering = false;
  }

  private tryRestart(): void {
    this.timer = null;
    if (this.attempts === MAX_ICE_RESTARTS) {
      this.cancel();
      this.onFailure();
      return;
    }
    this.attempts++;
    // Keep the deadline even if signaling is offline or negotiation is blocked.
    this.timer = setTimeout(() => this.tryRestart(), ICE_RESTART_TIMEOUT_MS);
    this.restart();
  }
}
