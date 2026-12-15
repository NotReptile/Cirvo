import type { VoiceParticipant } from "./voiceChannelManager";

export interface ScreenSelection {
  all: boolean;
  sessionIds: string[];
}

// Only live, local subscriptions. Nothing about other users is persisted.
// The channel-wide buttons override the default until this membership ends.
export class ScreenSubscriptions {
  private readonly exceptions = new Set<string>();

  constructor(private automatic: boolean) {}

  setAll(watch: boolean): void {
    this.automatic = watch;
    this.exceptions.clear();
  }

  set(sessionId: string, watch: boolean): void {
    if (watch === this.automatic) this.exceptions.delete(sessionId);
    else this.exceptions.add(sessionId);
  }

  watches(sessionId: string): boolean {
    return this.automatic !== this.exceptions.has(sessionId);
  }

  // Track replacement and reconnect keep the user's choices. A real stop or
  // a new membership ends the old selection, even if the login id is reused.
  reconcile(before: VoiceParticipant[], after: VoiceParticipant[], self: string | null): VoiceParticipant[] {
    for (const id of this.exceptions) {
      const current = after.find(p => p.sessionId === id);
      const old = before.find(p => p.sessionId === id);
      if (!current || id === self || current.screenSharing === false ||
          (old?.membershipId && current.membershipId && old.membershipId !== current.membershipId)) {
        this.exceptions.delete(id);
      }
    }
    return after.map(p => {
      const watchingScreen = p.sessionId !== self && p.screenSharing ? this.watches(p.sessionId) : undefined;
      return watchingScreen === p.watchingScreen ? p : { ...p, watchingScreen };
    });
  }

  selection(participants: VoiceParticipant[]): ScreenSelection {
    const all = this.automatic && !this.exceptions.size;
    return { all, sessionIds: all ? [] : participants.filter(p => p.watchingScreen).map(p => p.sessionId).sort() };
  }
}
