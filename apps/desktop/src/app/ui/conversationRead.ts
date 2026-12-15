import { watchForeground } from "../motion";
import { queueRender } from "../runtime";
import { uiContext } from "../state";
import type { Message } from "../types";
import { focusHistory, loadingHistory, visibleRange } from "./history";
import { isChannelMuted, markChannelRead, readOpenChannelNotifications } from "./loaders";
import { updateMessageList } from "./messageList";
import { pluralizeNew } from "./messageView";

type Cursor = Pick<Message, "id" | "createdAt">;
interface Batch {
  firstId: string;
  last: Cursor;
  count: number;
  reveal: boolean;
}
interface Progress {
  revision: number;
  seen?: Cursor;
  missed?: Batch;
}

// Keep IDs and timestamps only. The visual divider survives acknowledgement for
// this visit, whereas counts and the server receipt follow actual visibility.
const progress = new Map<string, Progress>();
let revision = 0;
let foreground = true;
const cursor = ({ id, createdAt }: Cursor): Cursor => ({ id, createdAt });

export function resetConversationReads(): void {
  watchedDialog?.disconnect();
  watchedDialog = undefined;
  progress.clear();
  uiContext.state.firstUnreadId = null;
  uiContext.state.unread = {};
}

export function observeConversationReads(): void {
  watchForeground(active => {
    foreground = active;
    if (active) syncConversationReads();
  });
  document.addEventListener("close", syncConversationReads, true);
}

function track(channelId: string): Progress {
  const entry = progress.get(channelId) ?? { revision: 0 };
  entry.revision = ++revision;
  progress.set(channelId, entry);
  return entry;
}

function countFor(id: string): number {
  const { unread, dms } = uiContext.state;
  return dms.find(dm => dm.channelId === id)?.unreadCount ?? unread[id] ?? 0;
}

function setCount(id: string, count: number, lastMessageAt?: string): void {
  const state = uiContext.state;
  const badge = isChannelMuted(id) ? 0 : count;
  state.unread[id] = badge;
  const index = state.dms.findIndex(dm => dm.channelId === id);
  if (index < 0) return;
  const dm = state.dms[index];
  if (dm.unreadCount === badge && !lastMessageAt) return;
  const next = state.dms.slice();
  next[index] = { ...dm, unreadCount: badge, lastMessageAt: lastMessageAt ?? dm.lastMessageAt };
  state.dms = next;
  state.dmUnreadTotal = next.reduce((total, item) => total + (item.unreadCount ?? 0), 0);
}

export const readRevision = (id?: string): number => id ? (progress.get(id)?.revision ?? 0) : revision;
export const firstMissedMessage = (id: string): string | undefined => progress.get(id)?.missed?.firstId;

// A delayed channel/DM snapshot must not erase a later arrival or revive a
// badge just acknowledged by the viewer.
export function unreadFromSnapshot(id: string, count: number, started: number): number {
  if (isChannelMuted(id)) return 0;
  const entry = progress.get(id);
  if (entry && entry.revision > started) return countFor(id);
  if (entry?.missed) return Math.max(count, entry.missed.count);
  if (id === uiContext.state.selectedChannelId && viewingConversation(id)) return 0;
  return count;
}

let watchedDialog: MutationObserver | undefined;

function visibleList(id: string): HTMLElement | null {
  const { selectedChannelId, modal, me } = uiContext.state;
  if (!id || id !== selectedChannelId || !me || modal || !foreground ||
      document.visibilityState !== "visible" || !document.hasFocus()) return null;
  // Confirmations are mounted outside #region-modal, independent of app renders.
  const dialogs = document.getElementById("cirvo-dialogs");
  if (dialogs?.childElementCount) {
    if (!watchedDialog) {
      watchedDialog = new MutationObserver(() => {
        if (dialogs.childElementCount) return;
        watchedDialog?.disconnect();
        watchedDialog = undefined;
        syncConversationReads();
      });
      watchedDialog.observe(dialogs, { childList: true });
    }
    return null;
  }
  for (const dialog of document.getElementsByTagName("dialog")) if (dialog.matches(":modal")) return null;
  const list = uiContext.rootEl.querySelector<HTMLElement>("#message-list");
  return list?.clientHeight ? list : null;
}

export const atListBottom = (list: HTMLElement): boolean =>
  list.scrollHeight - list.clientHeight - list.scrollTop <= 4;

export function viewingConversation(id: string): boolean {
  if (!uiContext.state.stickToBottom || progress.get(id)?.missed || loadingHistory()) return false;
  const list = visibleList(id);
  return !!list && atListBottom(list);
}

function viewed(id: string, last: Message): void {
  const entry = track(id);
  const changed = entry.missed || countFor(id);
  const advance = entry.seen?.id !== last.id;
  entry.seen = cursor(last);
  entry.missed = undefined;
  if (changed || uiContext.state.unread[id] === undefined) setCount(id, 0);
  if (changed) queueRender(uiContext.state.dmMode ? "all" : "channels");
  if (advance) void markChannelRead(id, last.id);
}

// Called before insertion, so the distance to the bottom still reflects the
// user's position, not the height of the arriving message.
export function receiveMessage(id: string, message: Message): void {
  const state = uiContext.state;
  const selected = id === state.selectedChannelId;
  if (selected && state.stickToBottom) {
    // A wheel gesture can move the element before its scroll event fires.
    const list = visibleList(id);
    if (list && !atListBottom(list)) state.stickToBottom = false;
    else {
      state.windowStart = null;
      if (list && !progress.get(id)?.missed) {
        if (!loadingHistory()) viewed(id, message);
        return;
      }
    }
  }
  if (selected && !state.stickToBottom && state.windowStart === null) {
    state.windowStart = visibleRange().start;
  }
  if (message.authorId === state.me?.id) {
    if (!selected) setCount(id, countFor(id), message.createdAt);
    return;
  }
  const entry = track(id);
  if (entry.missed?.last.id === message.id || entry.seen?.id === message.id) return;
  const batch = entry.missed ??= {
    firstId: message.id, last: cursor(message), count: countFor(id), reveal: !selected || state.stickToBottom,
  };
  batch.last = cursor(message);
  batch.count++;
  setCount(id, batch.count, message.createdAt);
  if (selected) {
    state.firstUnreadId = batch.firstId;
    queueRender(state.dmMode ? "all" : "channels");
  }
}

export function openHistory(id: string, live: ReadonlySet<string>, lastReadAt?: string, lastMessageId?: string): void {
  const state = uiContext.state;
  const entry = track(id);
  const last = state.messages.at(-1);
  if (!last) return;
  const cutoff = Math.max(...[lastReadAt, entry.seen?.createdAt].map(value => Date.parse(value ?? "")).filter(Number.isFinite));
  const known = state.messages.findIndex(m => m.id === entry.seen?.id);
  const received = state.messages.findIndex(m => m.id === lastMessageId);
  const foreign = state.messages.filter((m, index) =>
    index > Math.max(known, received) && m.authorId !== state.me?.id && !live.has(m.id));
  const count = countFor(id);
  const unseen = Number.isFinite(cutoff) || received >= 0
    ? foreign.filter(m => Date.parse(m.createdAt) > cutoff)
    : foreign.slice(Math.max(0, foreign.length - count));
  const pending = entry.missed;
  // Local arrivals may have the same timestamp as a receipt. Prefer the
  // explicit first ID over a timestamp comparison in that case.
  const first = pending && state.messages.find(m => m.id === pending.firstId);
  if (first && (!unseen.length || Date.parse(first.createdAt) <= Date.parse(unseen[0].createdAt))) {
    state.firstUnreadId = first.id;
    pending.reveal = true;
  } else if (unseen.length) {
    state.firstUnreadId = unseen[0].id;
    entry.missed = {
      firstId: unseen[0].id, last: cursor(unseen.at(-1)!),
      count: Math.max(unseen.length, count), reveal: true,
    };
  }
  if (entry.missed) setCount(id, entry.missed.count);
  else if (last.authorId !== state.me?.id && last.id !== lastMessageId && viewingConversation(id)) viewed(id, last);
}

// Reconnect can deliver both an unread snapshot and the same messages in the
// tail page. Fold them together instead of counting the recovered posts twice.
export function recoverMissedMessages(id: string, messages: Message[]): void {
  const foreign = messages.filter(message => message.authorId !== uiContext.state.me?.id);
  if (!foreign.length) return;
  const entry = track(id);
  const prior = entry.missed;
  const last = foreign.at(-1)!;
  entry.missed = {
    firstId: prior?.firstId ?? foreign[0].id,
    last: cursor(last),
    count: Math.max(countFor(id), (prior?.count ?? 0) + foreign.length),
    reveal: prior?.reveal ?? uiContext.state.stickToBottom,
  };
  uiContext.state.firstUnreadId = entry.missed.firstId;
  setCount(id, entry.missed.count, last.createdAt);
}

export function forgetUnread(id: string): void {
  progress.delete(id);
  if (id === uiContext.state.selectedChannelId) uiContext.state.firstUnreadId = null;
}

export function acknowledgeRead(id: string, lastMessageId?: string, lastReadAt?: string): boolean {
  const entry = progress.get(id);
  const batch = entry?.missed;
  // A socket echo of an earlier POST can arrive after the next message.
  if (batch && lastMessageId && batch.last.id !== lastMessageId) return false;
  if (batch && !lastMessageId && lastReadAt && Date.parse(batch.last.createdAt) > Date.parse(lastReadAt)) return false;
  if (!batch && !countFor(id)) return false;
  const current = track(id);
  if (batch) current.seen = batch.last;
  current.missed = undefined;
  setCount(id, 0);
  return true;
}

export function removeUnreadMessage(id: string, messageId: string): void {
  const state = uiContext.state;
  const batch = progress.get(id)?.missed;
  if (id !== state.selectedChannelId) return;
  const index = state.messages.findIndex(m => m.id === messageId);
  const first = state.messages.findIndex(m => m.id === state.firstUnreadId);
  if (first < 0 || index < first || state.messages[index].authorId === state.me?.id) return;
  if (index === first) {
    state.firstUnreadId = batch
      ? state.messages.slice(first + 1).find(m => m.authorId !== state.me?.id)?.id ?? null
      : null;
  }
  if (!batch) return;
  if (!state.firstUnreadId || batch.count <= 1) {
    track(id).missed = undefined;
    setCount(id, 0);
  } else {
    batch.firstId = state.firstUnreadId;
    setCount(id, --batch.count);
  }
  queueRender(state.dmMode ? "all" : "channels");
}

function revealFirstUnread(list: HTMLElement, batch: Batch): void {
  batch.reveal = false;
  const state = uiContext.state;
  let divider = list.querySelector<HTMLElement>(".new-messages-divider");
  if (!divider) {
    const index = state.messages.findIndex(m => m.id === batch.firstId);
    if (index < 0) return;
    state.stickToBottom = false;
    focusHistory(index);
    updateMessageList();
    divider = list.querySelector<HTMLElement>(".new-messages-divider");
  }
  if (!divider) return;
  const offset = divider.getBoundingClientRect().top - list.getBoundingClientRect().top;
  if (offset < 0 || offset >= list.clientHeight) {
    list.scrollTop += offset - 12;
    state.stickToBottom = atListBottom(list) && visibleRange().end === state.messages.length;
  }
}

export function syncConversationReads(): void {
  const state = uiContext.state;
  const id = state.selectedChannelId;
  if (!id) return;
  const batch = progress.get(id)?.missed;
  const button = uiContext.rootEl.querySelector<HTMLButtonElement>("#jump-to-unread");
  if (!batch && !state.notifications.some(item => !item.readAt && item.payload.channelId === id)) {
    if (button && !button.hidden) button.hidden = true;
    return;
  }
  const list = state.stickToBottom && !loadingHistory() && visibleList(id);
  if (list && atListBottom(list)) {
    if (batch?.reveal) revealFirstUnread(list, batch);
    if (state.stickToBottom) {
      const last = state.messages.at(-1);
      if (batch && last) viewed(id, last);
      if (state.notifications.length) readOpenChannelNotifications();
    }
  }
  if (button) {
    button.hidden = state.stickToBottom || !batch;
    if (!button.hidden && batch) button.textContent = `↓ ${batch.count} ${pluralizeNew(batch.count)}`;
  }
}
