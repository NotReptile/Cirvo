import type { RealtimeEvent } from "../../realtime/realtimeClient";
import { readAudioUpdate, type VoiceAudioUpdate } from "../../call/voiceAudioStatus";
import { isApiError } from "../../network/httpClient";
import { withVoiceModeration, type VoiceModerationState } from "../../call/voiceModeration";
import { queueRender } from "../runtime";
import { uiContext } from "../state";
import type { VoicePeekParticipant } from "../types";

type Departure = { sessionId: string; membershipId?: string; occurredAt?: string };
type VoiceChange =
  | { kind: "joined"; participant: VoicePeekParticipant }
  | { kind: "audio"; status: VoiceAudioUpdate }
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
  if (change.kind === "audio") {
    const { status } = change;
    const member = items.find(row => row.membershipId === status.membershipId && !row.bot);
    if (!member || (member.audioRevision ?? -1) >= status.audioRevision) return items;
    return items.map(row => row === member ? { ...row, ...status } : row);
  }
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

export function applyAudioToPeek(event: RealtimeEvent): void {
  const { state } = uiContext;
  const { channelId, workspaceId } = event;
  if (!channelId || !workspaceId || workspaceId !== state.selectedWorkspaceId ||
      !state.channels.some(ch => ch.id === channelId && ch.workspaceId === workspaceId && ch.kind === "voice")) return;
  const status = readAudioUpdate(event.payload);
  if (!status || !status.audioRevision) return;
  const rows = state.voicePeekAll[channelId] ?? [];
  if (!rows.some(p => p.membershipId === status.membershipId)) {
    // A status can overtake a join. An authoritative roster supplies identity;
    // a status alone must never create a participant or revive one who left.
    void loadVoicePeek(workspaceId, channelId).catch(() => undefined);
  }
  const change = { kind: "audio", status } as const;
  const request = pending.get(channelId);
  if (request?.current()) request.changes.push(change);
  setParticipants(channelId, applyChange(rows, change));
}

export function forgetVoicePeek(channelId: string): void {
  pending.delete(channelId);
  delete uiContext.state.voicePeekAll[channelId];
}

export async function refreshVoicePeeks(workspaceId: string, generation = uiContext.syncGeneration): Promise<void> {
  const { state } = uiContext;
  if (generation !== uiContext.syncGeneration || workspaceId !== state.selectedWorkspaceId) return;
  const visible = new Set(state.channels.filter(c => c.kind === "voice" && c.workspaceId === workspaceId).map(c => c.id));
  for (const id of [...pending.keys(), ...Object.keys(state.voicePeekAll)]) {
    if (!visible.has(id)) forgetVoicePeek(id);
  }
  await Promise.allSettled(Array.from(visible, id => loadVoicePeek(workspaceId, id, generation)));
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

export function loadVoicePeek(workspaceId: string, channelId: string, generation = uiContext.syncGeneration, fresh = false): Promise<void> {
  const client = uiContext.httpClient;
  const sessionId = client.getTokens()?.sessionId;
  const cache = uiContext.state.voicePeekAll;
  const current = () => uiContext.syncGeneration === generation && uiContext.state.selectedWorkspaceId === workspaceId &&
    uiContext.httpClient === client && client.getTokens()?.sessionId === sessionId && cache === uiContext.state.voicePeekAll &&
    uiContext.state.channels.some(channel => channel.id === channelId && channel.workspaceId === workspaceId && channel.kind === "voice");
  if (!current()) return Promise.resolve();
  const existing = pending.get(channelId);
  // A read started before a moderation action or leave may still include the bot.
  if (!fresh && existing?.current()) return existing.done;

  const changes: VoiceChange[] = [];
  const request: VoiceRequest = {
    current,
    changes,
    done: client.get<{ items: VoicePeekParticipant[] }>(`/api/v1/channels/${channelId}/voice/participants`)
      .then(data => {
        if (pending.get(channelId) !== request || !current()) return;
        // HTTP may describe the room before events that arrived while it was loading.
        const known = new Map((cache[channelId] ?? []).map(row => [row.membershipId, row]));
        const snapshot = (data.items ?? []).map(row => {
          const previous = row.membershipId && readAudioUpdate(known.get(row.membershipId));
          return previous && previous.audioRevision > (row.audioRevision ?? -1) ? { ...row, ...previous } : row;
        });
        const roster = changes.filter(c => c.kind !== "audio").reduce<VoicePeekParticipant[]>(applyChange, snapshot);
        // Match switches by the exact generation after applying joins and leaves.
        setParticipants(channelId, changes.filter(c => c.kind === "audio").reduce<VoicePeekParticipant[]>(applyChange, roster));
      })
      .catch(error => {
        if (pending.get(channelId) !== request || !current()) return;
        if (isApiError(error) && (error.status === 403 || error.status === 404)) {
          // A denied snapshot invalidates earlier rows. Only channel-scoped joins
          // delivered after the request started can independently supply identity.
          const live = changes.reduce<VoicePeekParticipant[]>((rows, change) => {
            if (change.kind === "joined") return joined(rows, change.participant);
            return change.kind === "left" ? rows.filter(row => !matchesDeparture(row, change.departure)) : rows;
          }, []);
          setParticipants(channelId, live);
        }
        throw error;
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
