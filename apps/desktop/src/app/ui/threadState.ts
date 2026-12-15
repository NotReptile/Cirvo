import type { AppState, Channel, Message } from "../types";

// Late pages and replayed events can arrive after a successful deletion.
// Reopening the same root creates a fresh UUID, so only remember thread IDs.
const recentDeletions = new Set<string>();

export function rememberThreadDeletion(id: string): void {
  recentDeletions.add(id);
  if (recentDeletions.size > 512) recentDeletions.delete(recentDeletions.values().next().value!);
}

export function wasThreadDeleted(id?: string | null): boolean {
  return !!id && recentDeletions.has(id);
}

export function withoutDeletedThread<T extends Message>(message: T): T {
  return wasThreadDeleted(message.thread?.threadId) ? { ...message, thread: null } : message;
}

export function clearThreadReferences(state: AppState, ids: ReadonlySet<string>): void {
  for (const id of ids) {
    state.attachmentDrafts.delete(id);
    delete state.unread[id];
  }
  const clean = (m: Message) => m.thread && ids.has(m.thread.threadId) ? { ...m, thread: null } : m;
  state.notifications = state.notifications.filter(n => !n.payload.channelId || !ids.has(n.payload.channelId));
  state.search.hits = state.search.hits.filter(hit => !ids.has(hit.channelId));
  if (state.channelPinsChannelId && ids.has(state.channelPinsChannelId)) {
    state.channelPinsChannelId = null;
    state.channelPinsLoading = false;
    state.pinsPopupOpen = false;
    state.channelPins = [];
  } else {
    state.channelPins = state.channelPins.map(clean);
  }
  state.messages = state.messages.map(clean);
}

// On a full snapshot the cursor may have expired. A missing thread can also
// mean access was revoked, so don't blacklist the ID or erase a saved draft.
export function reconcileThreadSnapshot(state: AppState, next: Channel[]): string | undefined {
  const visible = new Map(next.map(c => [c.id, c]));
  const missing = new Set<string>();
  let parent: string | undefined;
  for (const channel of state.channels) {
    if (channel.kind !== "thread" || !channel.parentChannelId || visible.has(channel.id)) continue;
    missing.add(channel.id);
    if (channel.id === state.selectedChannelId && visible.get(channel.parentChannelId)?.kind === "text") {
      parent = channel.parentChannelId;
    }
  }
  if (missing.size) clearThreadReferences(state, missing);
  return parent;
}
