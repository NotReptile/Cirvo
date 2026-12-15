import type { AppState, Channel, ChannelCategory } from "../types";

// POST and the corresponding realtime event describe the same creation.
// Whichever arrives second must leave later edits and personal actions intact.
export function insertCreatedCategory(
  state: Pick<AppState, "selectedWorkspaceId" | "categories">,
  category: ChannelCategory,
): boolean {
  if (!category?.id || category.workspaceId !== state.selectedWorkspaceId ||
      state.categories.some(c => c.id === category.id)) return false;
  state.categories = [...state.categories, category];
  return true;
}

export function insertCreatedChannel(
  state: Pick<AppState, "selectedWorkspaceId" | "channels">,
  channel: Channel,
): boolean {
  if (!channel?.id || channel.workspaceId !== state.selectedWorkspaceId ||
      state.channels.some(c => c.id === channel.id)) return false;
  state.channels = [...state.channels, channel];
  return true;
}

// Same order as the server, including categories sharing a position.
export function compareCategories(a: ChannelCategory, b: ChannelCategory): number {
  return a.position - b.position || Date.parse(a.createdAt) - Date.parse(b.createdAt);
}
