import type { RealtimeEvent } from "../../realtime/realtimeClient";
import { t } from "../i18n";

const labels = {
  loading: "chat.assistant.activity.loading",
  answering: "chat.assistant.activity.answering",
  busy: "chat.assistant.activity.busy",
  timeout: "chat.assistant.activity.timeout",
  unavailable: "chat.assistant.activity.unavailable",
} as const;

type Phase = keyof typeof labels;
type Activity = { phase: Phase; expiresAt: number };

const activityByChannel = new Map<string, Map<string, Activity>>();
let timer: ReturnType<typeof setTimeout> | undefined;

function channelKey(workspaceId: string, channelId: string): string {
  return JSON.stringify([workspaceId, channelId]);
}

function schedulePrune(update: () => void): void {
  clearTimeout(timer);
  const now = Date.now();
  let nextExpiry = Infinity;
  for (const [channel, entries] of activityByChannel) {
    for (const [id, activity] of entries) {
      if (activity.expiresAt <= now) entries.delete(id);
      else nextExpiry = Math.min(nextExpiry, activity.expiresAt);
    }
    if (entries.size === 0) activityByChannel.delete(channel);
  }
  if (Number.isFinite(nextExpiry)) {
    timer = setTimeout(() => {
      schedulePrune(update);
      update();
    }, nextExpiry - now);
  }
}

export function noteAssistantActivity(event: RealtimeEvent, update: () => void): void {
  const { workspaceId, channelId } = event;
  const payload = event.payload as { requestId?: unknown; phase?: unknown } | null;
  if (!workspaceId || !channelId || typeof payload?.requestId !== "string" ||
      typeof payload.phase !== "string") return;
  const key = channelKey(workspaceId, channelId);
  const entries = activityByChannel.get(key) ?? new Map<string, Activity>();
  const phase = payload.phase;
  if (phase === "done") {
    entries.delete(payload.requestId);
  } else if (Object.hasOwn(labels, phase)) {
    // Keep active phases visible through the server's 34m15s request deadline.
    const ttl = phase === "loading" || phase === "answering" ? 2_060_000 : 8_000;
    entries.delete(payload.requestId);
    entries.set(payload.requestId, { phase: phase as Phase, expiresAt: Date.now() + ttl });
    activityByChannel.set(key, entries);
  }
  schedulePrune(update);
  update();
}

export function assistantActivity(workspaceId: string, channelId: string): { phase: Phase; label: string } | undefined {
  const entries = activityByChannel.get(channelKey(workspaceId, channelId));
  const last = entries && Array.from(entries.values()).at(-1);
  return last && last.expiresAt > Date.now() ? { phase: last.phase, label: t(labels[last.phase]) } : undefined;
}

export function resetAssistantActivity(): void {
  clearTimeout(timer);
  activityByChannel.clear();
}
