import type { AppState, NotifLevel } from "./types";

// Упоминания и ответы приходят также как message.created. Один и тот же
// пост не должен увеличивать число на панели задач дважды.
export function unreadBadgeCount(
  state: Pick<AppState, "unread" | "dms" | "notifications">,
  level: (id: string, workspaceId?: string) => NotifLevel,
): number {
  const counts = new Map<string, number>();
  for (const [id, count] of Object.entries(state.unread)) {
    if (count > 0 && level(id) === "all") counts.set(id, count);
  }
  for (const dm of state.dms) {
    if (dm.unreadCount && level(dm.channelId) === "all") {
      counts.set(dm.channelId, Math.max(counts.get(dm.channelId) ?? 0, dm.unreadCount));
    }
  }
  const notified = new Map<string, Set<string>>();
  let total = 0;
  for (const item of state.notifications) {
    if (item.readAt) continue;
    const { channelId, workspaceId, messageId } = item.payload;
    if (!channelId) { total++; continue; }
    if (level(channelId, workspaceId) === "none") continue;
    const ids = notified.get(channelId) ?? new Set<string>();
    ids.add(messageId || item.id);
    notified.set(channelId, ids);
  }
  for (const [id, ids] of notified) counts.set(id, Math.max(counts.get(id) ?? 0, ids.size));
  for (const count of counts.values()) total += count;
  return total;
}
