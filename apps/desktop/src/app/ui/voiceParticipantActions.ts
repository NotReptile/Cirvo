import { uiContext } from "../state";
import type { Channel, VoicePeekParticipant, VoiceRosterTarget } from "../types";
import { canWorkspace } from "./capabilities";
import { applyPttModeToActiveSessions, selectChannel } from "./loaders";
import { moveMusicBot } from "./musicPlayer";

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
    await uiContext.voiceMgr.join(destinationId);
    applyPttModeToActiveSessions();
    if (uiContext.state.selectedWorkspaceId === target.channel.workspaceId)
      await selectChannel(destinationId);
  } else if (kind === "music" && target.participant.membershipId) {
    await moveMusicBot(target.channel.id, destinationId, target.participant.membershipId);
  } else if (kind === "participant") {
    await uiContext.voiceMgr.moveParticipant(target.channel.id, destinationId, target.participant.sessionId);
  }
}
