export const VOICE_MESH_RESTRICTED = "Голос ограничен администратором. Подключение снова станет доступно после снятия ограничения.";

export interface VoiceModerationState {
  workspaceId: string;
  userId: string;
  serverMuted: boolean;
  serverDeafened: boolean;
  revision: number;
}

export interface VoiceModerationFlags {
  serverMuted?: boolean;
  serverDeafened?: boolean;
  revision?: number;
}

export function readVoiceModeration(value: unknown): VoiceModerationState | null {
  const state = value as Partial<VoiceModerationState> | null;
  if (!state || typeof state.workspaceId !== "string" || typeof state.userId !== "string" ||
      typeof state.serverMuted !== "boolean" || typeof state.serverDeafened !== "boolean" ||
      typeof state.revision !== "number" || !Number.isSafeInteger(state.revision)) return null;
  return state as VoiceModerationState;
}

export function withVoiceModeration<T extends VoiceModerationFlags>(
  participant: T,
  state: VoiceModerationState,
): T {
  if ((participant.revision ?? -1) >= state.revision) return participant;
  return {
    ...participant,
    serverMuted: state.serverMuted,
    serverDeafened: state.serverDeafened,
    revision: state.revision,
  };
}
