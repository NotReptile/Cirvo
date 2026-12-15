import { uiContext } from "../state";
import type { MessageCardPreset } from "../types";
import { isProfileCard } from "../profileCollections";
import { dmsByPeer, friendsById, membersById } from "./indexes";
import { musicBotName } from "./musicIdentity";

type AppearancePatch = {
  displayName?: string;
  avatarMediaId?: string;
  bannerMediaId?: string;
  bannerColor?: string;
  callCard?: string;
  callCardMediaId?: string;
  profileTheme?: string;
  nameGradient?: string;
  avatarDecoration?: string;
  profileEffect?: string;
  badgeEmoji?: string;
  badgeLabel?: string;
  messageCard?: MessageCardPreset;
};

const appearanceKeys = [
  "displayName", "avatarMediaId", "profileTheme", "nameGradient", "avatarDecoration",
  "profileEffect", "badgeEmoji", "badgeLabel", "messageCard",
  "callCard", "callCardMediaId", "bannerMediaId", "bannerColor",
] as const;

let revision = 0;
const updates = new Map<string, { revision: number; patch: AppearancePatch; timestamp: number }>();

export function normalizeMessageCard(value: unknown): MessageCardPreset {
  return isProfileCard(value) ? value : "";
}

export function profileAppearanceRevision(): number {
  return revision;
}

export function resetProfileAppearance(): void {
  updates.clear();
  uiContext.peerProfileCache.clear();
}

export function applyAppearanceSnapshot<T extends AppearancePatch>(
  userId: string,
  snapshot: T,
  started: number,
): T {
  const latest = updates.get(userId);
  return latest && latest.revision > started ? { ...snapshot, ...latest.patch } : snapshot;
}

export function applyUserAppearanceUpdate(
  userId: string,
  data: Record<string, unknown>,
): void {
  const timestamp = typeof data.updatedAt === "string" ? Date.parse(data.updatedAt) : NaN;
  const latest = updates.get(userId);
  if (latest && timestamp < latest.timestamp) return;
  const patch: AppearancePatch = {};
  for (const key of appearanceKeys) {
    const value = data[key];
    if (key === "messageCard") {
      if (value !== undefined) patch.messageCard = normalizeMessageCard(value);
    } else if (typeof value === "string") {
      patch[key] = value;
    }
  }
  updates.set(userId, { revision: ++revision, timestamp, patch: { ...latest?.patch, ...patch } });
  const state = uiContext.state;
  const cached = uiContext.peerProfileCache.get(userId);
  if (cached) uiContext.peerProfileCache.set(userId, { ...cached, ...patch });
  if (state.me?.id === userId) state.me = { ...state.me, ...patch };
  if (state.userProfileTarget === userId && state.userProfileData)
    state.userProfileData = { ...state.userProfileData, ...patch };
  if (membersById().has(userId))
    state.members = state.members.map(member => member.userId === userId ? { ...member, ...patch } : member);
  if (dmsByPeer().has(userId))
    state.dms = state.dms.map(dm => dm.peer.userId === userId ? { ...dm, peer: { ...dm.peer, ...patch } } : dm);
}

export function resolveAuthorAppearance(userId: string) {
  const state = uiContext.state;
  const me = state.me?.id === userId ? state.me : null;
  const member = membersById().get(userId);
  const peer = dmsByPeer().get(userId)?.peer;
  const friend = friendsById().get(userId);
  const cached = uiContext.peerProfileCache.get(userId);
  const visibleProfile = state.dmMode && peer ? peer : member ?? peer ?? cached;
  const formatting = visibleProfile ?? updates.get(userId)?.patch;
  const workspace = me && !state.dmMode
    ? state.workspaces.find(item => item.id === state.selectedWorkspaceId)
    : null;
  const username = me?.username || visibleProfile?.username || friend?.username || "";
  const displayName = me?.displayName ?? formatting?.displayName ?? friend?.displayName;
  return {
    username,
    displayName,
    avatarMediaId: me?.avatarMediaId ?? formatting?.avatarMediaId,
    avatarDecoration: me?.avatarDecoration ?? formatting?.avatarDecoration,
    nameGradient: me?.nameGradient ?? formatting?.nameGradient,
    badgeEmoji: me?.badgeEmoji ?? formatting?.badgeEmoji,
    badgeLabel: me?.badgeLabel ?? formatting?.badgeLabel,
    customStatus: me?.customStatus ?? visibleProfile?.customStatus,
    messageCard: normalizeMessageCard(me?.messageCard ?? formatting?.messageCard),
    role: state.dmMode ? undefined : member?.role ?? workspace?.role,
  };
}

export function resolveVoiceAppearance(participant: {
  userId: string;
  bot?: string;
  displayName?: string;
  username?: string;
}) {
  const appearance = resolveAuthorAppearance(participant.userId);
  if (participant.bot === "music") return { appearance, name: musicBotName(participant.displayName) };
  const displayName = (appearance.displayName ?? participant.displayName)?.trim();
  const name = displayName || appearance.username || participant.username || participant.userId.slice(0, 8);
  return { appearance, name };
}

export function messageCardClass(preset: MessageCardPreset): string {
  return isProfileCard(preset) ? ` message-card message-card-${preset}` : "";
}
