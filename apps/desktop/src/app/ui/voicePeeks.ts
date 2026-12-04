import type { RealtimeEvent } from "../../realtime/realtimeClient";
import { withVoiceModeration, type VoiceModerationState } from "../../call/voiceModeration";
import { queueRender } from "../runtime";
import { uiContext } from "../state";
import type { VoicePeekParticipant } from "../types";

type Departure = { sessionId: string; membershipId?: string; occurredAt?: string };
type VoiceChange =
  | { kind: "joined"; participant: VoicePeekParticipant }
  | { kind: "moderation"; moderation: VoiceModerationState }
  | { kind: "left"; departure: Departure; survivor?: VoicePeekParticipant };
type VoiceRequest = { current: () => boolean; changes: VoiceChange[]; done: Promise<void> };

const pending = new Map<string, VoiceRequest>();

function keepsPrevious(previous: VoicePeekParticipant, participant: VoicePeekParticipant): boolean {
  const nextTime = Date.parse(participant.joinedAt);
  const previousTime = Date.parse(previous.joinedAt);
  return (!!participant.membershipId && participant.membershipId === previous.membershipId) || nextTime < previousTime ||
    (!!previous.membershipId && !participant.membershipId && nextTime === previousTime);
}

function joined(items: VoicePeekParticipant[], participant: VoicePeekParticipant): VoicePeekParticipant[] {
  const previous = items.find(row => row.sessionId === participant.sessionId);
  if (!previous) return [...items, participant];
  return keepsPrevious(previous, participant) ? items : items.map(row => row === previous ? participant : row);
}

function matchesDeparture(row: VoicePeekParticipant, departure: Departure): boolean {
  if (row.sessionId !== departure.sessionId) return false;
  if (row.membershipId && departure.membershipId) return row.membershipId === departure.membershipId;
  return !departure.occurredAt || !(Date.parse(row.joinedAt) > Date.parse(departure.occurredAt));
}

function applyChange(items: VoicePeekParticipant[], change: VoiceChange): VoicePeekParticipant[] {
  if (change.kind === "joined") return joined(items, change.participant);
  if (change.kind === "moderation") {
    const updated = items.map(participant => participant.userId === change.moderation.userId
      ? withVoiceModeration(participant, change.moderation) : participant);
    return updated.some((participant, index) => participant !== items[index]) ? updated : items;
  }
  const remaining = items.some(row => matchesDeparture(row, change.departure))
    ? items.filter(row => !matchesDeparture(row, change.departure))
    : items;
  return change.survivor ? joined(remaining, change.survivor) : remaining;
}

export function applyVoiceModerationToPeek(moderation: VoiceModerationState, channelId?: string): void {
  const { state } = uiContext;
  if (state.selectedWorkspaceId !== moderation.workspaceId) return;
  const { memberMenu } = state;
  if (memberMenu?.workspaceId === moderation.workspaceId && memberMenu.userId === moderation.userId &&
      moderation.revision > (memberMenu.moderation?.revision ?? -1)) {
    memberMenu.moderation = moderation;
    queueRender("all");
  }
  const change = { kind: "moderation", moderation } as const;
  for (const channel of state.channels) {
    if (channel.kind !== "voice" || (channelId && channel.id !== channelId)) continue;
    const request = pending.get(channel.id);
    if (request?.current()) request.changes.push(change);
    setParticipants(channel.id, applyChange(state.voicePeekAll[channel.id] ?? [], change));
  }
}

function setParticipants(channelId: string, items: VoicePeekParticipant[]): void {
  const { state } = uiContext;
  const previous = state.voicePeekAll[channelId];
  if (previous === items || (!previous && items.length === 0)) return;
  if (items.length) state.voicePeekAll[channelId] = items;
  else delete state.voicePeekAll[channelId];
  if (state.selectedChannelId === channelId && state.voiceSnapshot?.channelId !== channelId) queueRender("channels", "voice");
  else queueRender("channels");
}

export function loadVoicePeek(workspaceId: string, channelId: string, generation = uiContext.syncGeneration): Promise<void> {
  const client = uiContext.httpClient;
  const sessionId = client.getTokens()?.sessionId;
  const current = () => uiContext.syncGeneration === generation && uiContext.state.selectedWorkspaceId === workspaceId &&
    uiContext.httpClient === client && client.getTokens()?.sessionId === sessionId &&
    uiContext.state.channels.some(channel => channel.id === channelId && channel.workspaceId === workspaceId && channel.kind === "voice");
  if (!current()) return Promise.resolve();
  const existing = pending.get(channelId);
  if (existing?.current()) return existing.done;

  const changes: VoiceChange[] = [];
  const request: VoiceRequest = {
    current,
    changes,
    done: client.get<{ items: VoicePeekParticipant[] }>(`/api/v1/channels/${channelId}/voice/participants`)
      .then(data => {
        if (pending.get(channelId) !== request || !current()) return;
        // HTTP may describe the room before events that arrived while it was loading.
        setParticipants(channelId, changes.reduce(applyChange, data.items ?? []));
      })
      .catch(error => {
        if (pending.get(channelId) === request && current()) throw error;
      })
      .finally(() => {
        if (pending.get(channelId) === request) pending.delete(channelId);
      }),
  };
  pending.set(channelId, request);
  return request.done;
}

export function applyVoicePeekEvent(event: RealtimeEvent): void {
  const payload = event.payload as (VoicePeekParticipant & { channelId?: string }) | null;
  const channelId = payload?.channelId ?? event.channelId;
  const workspaceId = uiContext.state.selectedWorkspaceId;
  if (!payload?.sessionId || !channelId || !workspaceId || (event.workspaceId && event.workspaceId !== workspaceId)) return;
  const channels = uiContext.state.channels;
  if (!(channels.some(channel => channel.id === channelId && channel.kind === "voice" && channel.workspaceId === workspaceId) ||
    (channels.length === 0 && event.workspaceId === workspaceId))) return;

  const items = uiContext.state.voicePeekAll[channelId] ?? [];
  const previous = items.find(row => row.sessionId === payload.sessionId);
  let change: VoiceChange;
  if (event.event === "voice.joined") {
    change = { kind: "joined", participant: previous && keepsPrevious(previous, payload) ? previous : payload };
  } else {
    const departure = { sessionId: payload.sessionId, membershipId: payload.membershipId, occurredAt: event.occurredAt };
    // Keep an already known replacement even if the delayed snapshot has the old membership.
    const survivor = previous && !matchesDeparture(previous, departure) ? previous : undefined;
    change = { kind: "left", departure, survivor };
  }
  const request = pending.get(channelId);
  if (request?.current()) request.changes.push(change);
  setParticipants(channelId, applyChange(items, change));
}
