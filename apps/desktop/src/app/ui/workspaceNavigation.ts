import { uiContext } from "../state";
import type { Channel } from "../types";

// Per session, not per installation. Do not retain DM contents, channel
// history or private membership data when leaving the workspace.
const selections = new WeakMap<typeof uiContext.state, Map<string,string>>();
const key = (workspace: string) => JSON.stringify([uiContext.state.me?.id, workspace]);

export function rememberChannel(channelId = uiContext.state.selectedChannelId): void {
  const state = uiContext.state;
  if (!channelId || !state.selectedWorkspaceId) return;
  const channel = state.channels.find(c => c.id === channelId);
  if (!channel || channel.workspaceId !== state.selectedWorkspaceId || channel.archivedAt) return;
  let ids = selections.get(state);
  if (!ids) selections.set(state, ids = new Map());
  ids.set(key(channel.workspaceId), channel.id);
}

export function workspaceTarget(workspace: string, explicit?: string): Channel | undefined {
  const state = uiContext.state;
  const channels = state.channels.filter(c => c.workspaceId === workspace);
  if (explicit) return channels.find(c => c.id === explicit);
  const last = selections.get(state)?.get(key(workspace));
  return channels.find(c => c.id === last && !c.archivedAt)
    ?? channels.find(c => !c.archivedAt && c.kind !== "thread")
    ?? channels[0];
}

let pending: number | undefined;
export function beginWorkspaceLoad(generation: number): void { pending = generation; }
export function finishWorkspaceLoad(generation: number): void {
  if (pending === generation) pending = undefined;
}
export function workspaceLoading(): boolean {
  return pending !== undefined && pending === uiContext.syncGeneration && !uiContext.state.dmMode;
}

export function loadingRows(count = 5): string {
  return `<div class="conversation-skeleton" aria-hidden="true">${"<i></i>".repeat(count)}</div>`;
}
