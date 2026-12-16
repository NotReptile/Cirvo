import { uiContext } from "../state";
import { isApiError } from "../../network/httpClient";
import type { Channel, VoicePeekParticipant, VoiceRosterTarget } from "../types";
import { canWorkspace } from "./capabilities";
import { joinVoiceChannel, selectChannel } from "./loaders";
import { moveMusicBot } from "./musicPlayer";
import { loadVoicePeek } from "./voicePeeks";

export function voiceRoster(channelId: string): VoicePeekParticipant[] {
  const { voiceSnapshot, voicePeekAll } = uiContext.state;
  return voiceSnapshot?.channelId === channelId
    ? voiceSnapshot.participants
    : voicePeekAll[channelId] ?? [];
}

export function findVoiceTarget(userId: string, rosterTarget?: VoiceRosterTarget) {
  const { state } = uiContext;
  const channels = state.channels.filter(ch =>
    ch.workspaceId === state.selectedWorkspaceId && ch.kind === "voice" && !ch.archivedAt,
  );
  const localChannel = state.voiceSnapshot?.channelId;
  const search = rosterTarget
    ? channels.filter(ch => ch.id === rosterTarget.channelId)
    : [...channels.filter(ch => ch.id === localChannel), ...channels.filter(ch => ch.id !== localChannel)];
  for (const channel of search) {
    const participant = voiceRoster(channel.id).find(p =>
      p.userId === userId && (!rosterTarget ||
        (p.sessionId === rosterTarget.sessionId && (!rosterTarget.membershipId ||
          p.membershipId === rosterTarget.membershipId))),
    );
    if (participant) return { channel, participant };
  }
  return null;
}

export function protectsWorkspaceOwner(userId: string, workspaceId: string): boolean {
  const { state } = uiContext;
  return state.workspaces.find(w => w.id === workspaceId)?.ownerId === userId ||
    state.members.some(member => member.userId === userId && member.role === "owner");
}

export function voiceMoveKind(
  participant: Pick<VoicePeekParticipant, "userId" | "bot" | "membershipId">,
  self: boolean,
  workspaceId: string | null = uiContext.state.selectedWorkspaceId,
): "self" | "music" | "participant" | null {
  if (self) return "self";
  if (!workspaceId || participant.userId === uiContext.state.me?.id ||
      protectsWorkspaceOwner(participant.userId, workspaceId) ||
      !canWorkspace("voice.move_members", workspaceId)) return null;
  if (participant.bot) return participant.bot === "music" && participant.membershipId ? "music" : null;
  return "participant";
}

export function moveDestinations(source: Channel): Channel[] {
  return uiContext.state.channels.filter(channel =>
    channel.workspaceId === source.workspaceId && channel.kind === "voice" &&
    channel.id !== source.id && !channel.archivedAt &&
    (!Array.isArray(channel.actions) || channel.actions.includes("channel.view")),
  );
}

export async function disconnectVoiceTarget(channel: Channel, participant: VoicePeekParticipant): Promise<void> {
  const { httpClient, realtimeClient, state, syncGeneration } = uiContext;
  const account = httpClient.getTokens()?.sessionId;
  const { id: channelId, workspaceId } = channel;
  const { userId, sessionId, membershipId } = participant;
  if (!membershipId) return;
  const target = { userId, sessionId, membershipId };
  const current = () => uiContext.httpClient === httpClient && httpClient.getTokens()?.sessionId === account &&
    uiContext.realtimeClient === realtimeClient && state.selectedWorkspaceId === workspaceId &&
    uiContext.syncGeneration === syncGeneration;
  try {
    await httpClient.post(`/api/v1/channels/${encodeURIComponent(channelId)}/voice/disconnect`, target);
  } catch (error) {
    if (participant.bot !== "music" || !isApiError(error) || error.status !== 409 || error.code !== "conflict") throw error;
    if (!current()) return;
    // Never retry the kick against a replacement. A missing original membership
    // means the desired result has already been reached.
    await loadVoicePeek(workspaceId, channelId, syncGeneration, true);
    if (!current()) return;
    if (state.voicePeekAll[channelId]?.some(p => p.membershipId === membershipId)) throw error;
  }
  if (participant.bot === "music" && current()) realtimeClient.confirmMusicDeparture(workspaceId, channelId, target);
}

export async function moveVoiceTarget(
  userId: string,
  rosterTarget: VoiceRosterTarget,
  destinationId: string,
): Promise<void> {
  const target = findVoiceTarget(userId, rosterTarget);
  if (!target || !moveDestinations(target.channel).some(ch => ch.id === destinationId)) return;
  const voice = uiContext.voiceMgr.getSnapshot();
  const self = voice.channelId === target.channel.id && voice.selfSessionId === rosterTarget.sessionId;
  const kind = voiceMoveKind(target.participant, self, target.channel.workspaceId);
  if (kind === "self") {
    if (!await joinVoiceChannel(destinationId)) return;
    if (uiContext.state.selectedWorkspaceId === target.channel.workspaceId)
      await selectChannel(destinationId);
  } else if (kind === "music" && target.participant.membershipId) {
    await moveMusicBot(target.channel.id, destinationId, target.participant.membershipId);
  } else if (kind === "participant") {
    await uiContext.voiceMgr.moveParticipant(target.channel.id, destinationId, target.participant.sessionId);
  }
}
